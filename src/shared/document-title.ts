import type { AppLocale } from './types';

const PLACEHOLDER_TITLES: Record<AppLocale, string> = {
  'en-US': 'untitled',
  'zh-CN': '未命名',
};

export function placeholderTitleFor(locale: AppLocale): string {
  return PLACEHOLDER_TITLES[locale];
}
