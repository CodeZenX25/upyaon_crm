// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ApiClient } from '../lib/api/client';
import { fail, makeSession, makeUser, ok, routedFetch } from '../test/helpers';
import { AuthProvider, useAuth } from './auth-provider';

function Probe() {
  const { status, user, can, login, logout, sessionEnded, api } = useAuth();
  return (
    <div>
      <p data-testid="status">{status}</p>
      <p data-testid="user">{user?.email ?? '-'}</p>
      <p data-testid="ended">{String(sessionEnded)}</p>
      <p data-testid="can-users">{String(can('user:read'))}</p>
      <button
        onClick={() =>
          void login({ email: 'ada@example.com', password: 'pw' }).catch(() => undefined)
        }
      >
        login
      </button>
      <button onClick={() => void logout()}>logout</button>
      <button onClick={() => void api.listUsers({ page: 1, pageSize: 10 }).catch(() => undefined)}>
        call
      </button>
    </div>
  );
}

const renderWith = (fetchImpl: typeof fetch) =>
  render(
    <AuthProvider client={new ApiClient({ fetchImpl })}>
      <Probe />
    </AuthProvider>,
  );

describe('AuthProvider', () => {
  it('starts loading, silently refreshes with the cookie and becomes authenticated', async () => {
    const fetchImpl = routedFetch({ 'POST /api/auth/refresh': () => ok(makeSession('t1')) });
    renderWith(fetchImpl);
    expect(screen.getByTestId('status')).toHaveTextContent('loading');
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('authenticated'));
    expect(screen.getByTestId('user')).toHaveTextContent('ada@example.com');
    expect(screen.getByTestId('can-users')).toHaveTextContent('true');
  });

  it('is unauthenticated (and not "session ended") when there is no valid cookie on load', async () => {
    const fetchImpl = routedFetch({
      'POST /api/auth/refresh': () => fail(401, 'REFRESH_TOKEN_INVALID'),
    });
    renderWith(fetchImpl);
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated'));
    expect(screen.getByTestId('ended')).toHaveTextContent('false');
  });

  it('is unauthenticated when the first refresh cannot reach the server', async () => {
    const fetchImpl = routedFetch({
      'POST /api/auth/refresh': () => {
        throw new TypeError('offline');
      },
    });
    renderWith(fetchImpl);
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated'));
  });

  it('derives permissions from roles: an AGENT cannot read users', async () => {
    const agent = makeSession('t1', makeUser({ roles: ['AGENT'], email: 'agent@example.com' }));
    renderWith(routedFetch({ 'POST /api/auth/refresh': () => ok(agent) }));
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('authenticated'));
    expect(screen.getByTestId('can-users')).toHaveTextContent('false');
  });

  it('login authenticates; logout clears the session without flagging it as expired', async () => {
    const fetchImpl = routedFetch({
      'POST /api/auth/refresh': () => fail(401, 'REFRESH_TOKEN_INVALID'),
      'POST /api/auth/login': () => ok(makeSession('t2')),
      'POST /api/auth/logout': () => ok({ loggedOut: true }),
    });
    renderWith(fetchImpl);
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated'));
    await act(async () => screen.getByText('login').click());
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('authenticated'));
    await act(async () => screen.getByText('logout').click());
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated'));
    expect(screen.getByTestId('ended')).toHaveTextContent('false');
  });

  it('a failed login leaves the user signed out', async () => {
    const fetchImpl = routedFetch({
      'POST /api/auth/refresh': () => fail(401, 'REFRESH_TOKEN_INVALID'),
      'POST /api/auth/login': () => fail(401, 'INVALID_CREDENTIALS'),
    });
    renderWith(fetchImpl);
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated'));
    await act(async () => screen.getByText('login').click());
    expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated');
  });

  it('401 on an API call + failed refresh logs the user out and marks the session as ended', async () => {
    const fetchImpl = routedFetch({
      'POST /api/auth/refresh': [
        () => ok(makeSession('t1')),
        () => fail(401, 'REFRESH_TOKEN_INVALID'),
      ],
      'GET /api/users': () => fail(401, 'TOKEN_EXPIRED'),
    });
    renderWith(fetchImpl);
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('authenticated'));
    await act(async () => screen.getByText('call').click());
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated'));
    expect(screen.getByTestId('ended')).toHaveTextContent('true');
    expect(screen.getByTestId('user')).toHaveTextContent('-');
  });

  it('401 on an API call + successful refresh keeps the user signed in', async () => {
    const fetchImpl = routedFetch({
      'POST /api/auth/refresh': [() => ok(makeSession('t1')), () => ok(makeSession('t2'))],
      'GET /api/users': [
        () => fail(401, 'TOKEN_EXPIRED'),
        () => ok({ items: [], page: 1, pageSize: 10, total: 0, totalPages: 0 }),
      ],
    });
    renderWith(fetchImpl);
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('authenticated'));
    await act(async () => screen.getByText('call').click());
    await waitFor(() =>
      expect(fetchImpl.mock.calls.filter((c) => String(c[0]).includes('/users'))).toHaveLength(2),
    );
    expect(screen.getByTestId('status')).toHaveTextContent('authenticated');
  });
});
