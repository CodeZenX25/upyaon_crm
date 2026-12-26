import { useId, type ReactNode } from 'react';
import { Label } from '../ui/label';

export interface FieldControlProps {
  id: string;
  'aria-invalid': boolean;
  'aria-describedby': string | undefined;
  'aria-required': boolean | undefined;
}

/** Label + control + hint + error, wired together for screen readers. */
export function Field({
  label,
  error,
  hint,
  required,
  optionalLabel,
  children,
}: {
  label: string;
  error?: string;
  hint?: string;
  required?: boolean;
  /** Text shown next to the label for optional fields (translated by the caller). */
  optionalLabel?: string;
  children: (control: FieldControlProps) => ReactNode;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>
        {label}
        {optionalLabel && (
          <span className="ms-1 font-normal text-muted-foreground">({optionalLabel})</span>
        )}
      </Label>
      {children({
        id,
        'aria-invalid': Boolean(error),
        'aria-describedby': describedBy,
        'aria-required': required || undefined,
      })}
      {hint && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
