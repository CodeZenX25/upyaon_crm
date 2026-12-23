export const LOCALES = ['en', 'bn'] as const;
export type Locale = (typeof LOCALES)[number];

export const messages = {
  en: {
    title: 'RE-CRM',
    apiStatus: 'API status',
    checking: 'Checking…',
    healthy: 'Healthy',
    unhealthy: 'Unhealthy: database unavailable',
    unreachable: 'API unreachable',
    retry: 'Retry',
    language: 'বাংলা',
    languageLabel: 'Switch language to Bangla',
  },
  bn: {
    title: 'RE-CRM',
    apiStatus: 'এপিআই স্ট্যাটাস',
    checking: 'পরীক্ষা করা হচ্ছে…',
    healthy: 'সুস্থ',
    unhealthy: 'সমস্যা: ডাটাবেস পাওয়া যাচ্ছে না',
    unreachable: 'এপিআই পাওয়া যাচ্ছে না',
    retry: 'আবার চেষ্টা করুন',
    language: 'English',
    languageLabel: 'Switch language to English',
  },
} as const satisfies Record<Locale, Record<string, string>>;
