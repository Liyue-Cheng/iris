import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Code2, Copy, ExternalLink, FileText, FolderOpen, RefreshCw } from 'lucide-react';
import type { AppExternalLinkId, AppInfo, AppLegalDocumentId } from '@shared/types';
import { CHANNELS } from '@shared/protocol';
import { Button } from '@renderer/components/ui/button';
import { IrisMark } from '@renderer/components/layout/IrisMark';
import { writeClipboardText } from '@renderer/lib/clipboard';
import { APP_BUILD_TYPE_KEYS, appDiagnostics, formatAppPlatform } from '@renderer/lib/app-info';
import { Notice, SettingGroup, SettingRow } from './primitives';
import { UpdatePanel } from './UpdatePanel';

export function AboutPanel(): JSX.Element {
  const { t } = useTranslation();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [actionError, setActionError] = useState(false);
  const [copied, setCopied] = useState<'data' | 'diagnostics' | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(false);
    window.api
      .invoke<undefined, AppInfo>(CHANNELS.APP_INFO)
      .then((result) => {
        if (!cancelled) setInfo(result);
      })
      .catch(() => {
        if (!cancelled) {
          setInfo(null);
          setLoadError(true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadToken]);

  const openLegalDocument = async (id: AppLegalDocumentId): Promise<void> => {
    setActionError(false);
    try {
      await window.api.invoke(CHANNELS.APP_OPEN_LEGAL_DOCUMENT, { id });
    } catch {
      setActionError(true);
    }
  };

  const openExternalLink = async (id: AppExternalLinkId): Promise<void> => {
    setActionError(false);
    try {
      await window.api.invoke(CHANNELS.APP_OPEN_EXTERNAL_LINK, { id });
    } catch {
      setActionError(true);
    }
  };

  const revealUserData = async (): Promise<void> => {
    setActionError(false);
    try {
      await window.api.invoke(CHANNELS.APP_REVEAL_USER_DATA);
    } catch {
      setActionError(true);
    }
  };

  const copyText = async (text: string, kind: 'data' | 'diagnostics'): Promise<void> => {
    setActionError(false);
    if (await writeClipboardText(text)) setCopied(kind);
    else setActionError(true);
  };

  return (
    <div>
      <div className="mb-8 flex flex-col items-center pt-2 text-center">
        <IrisMark className="h-16 w-16" />
        <h2 className="mt-3 text-lg font-semibold text-foreground">{info?.name ?? 'Iris'}</h2>
        {info && (
          <p className="mt-0.5 text-xs text-muted-foreground">
            v{info.version} · {t(APP_BUILD_TYPE_KEYS[info.buildType])}
          </p>
        )}
        <p className="mt-2 max-w-md text-[13px] leading-relaxed text-muted-foreground">
          {t('settings.aboutDescription')}
        </p>
        {info && (
          <div className="mt-4 flex flex-wrap justify-center gap-1">
            <Button variant="ghost" size="sm" onClick={() => void openExternalLink('source')}>
              <Code2 />
              {t('settings.aboutSource')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void openExternalLink('releases')}>
              <ExternalLink />
              {t('settings.aboutReleases')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void openExternalLink('issues')}>
              <ExternalLink />
              {t('settings.aboutReportIssue')}
            </Button>
          </div>
        )}
      </div>

      {loadError && (
        <Notice
          tone="error"
          action={
            <Button variant="outline" size="sm" onClick={() => setReloadToken((value) => value + 1)}>
              <RefreshCw />
              {t('settings.aboutRetry')}
            </Button>
          }
        >
          {t('settings.aboutLoadError')}
        </Notice>
      )}
      {actionError && <Notice tone="error">{t('settings.aboutActionError')}</Notice>}
      <UpdatePanel />

      {loading && (
        <SettingGroup title={t('settings.aboutRuntime')}>
          <SettingRow label={t('settings.aboutVersion')}>
            <span className="text-[13px] text-muted-foreground">{t('settings.aboutLoading')}</span>
          </SettingRow>
        </SettingGroup>
      )}

      {info && !loading && (
        <>
          <SettingGroup title={t('settings.aboutRuntime')}>
            <SettingRow label={t('settings.aboutPlatform')}>
              <span className="text-[13px] text-muted-foreground">{formatAppPlatform(info.platform, info.arch)}</span>
            </SettingRow>
            <SettingRow label={t('settings.aboutRuntimeVersions')}>
              <span className="text-[13px] text-muted-foreground">
                Electron {info.electronVersion} · Chromium {info.chromiumVersion}
              </span>
            </SettingRow>
            <SettingRow label={t('settings.aboutDataDirectory')} stack>
              <div className="flex min-w-0 items-center gap-1">
                <code className="min-w-0 flex-1 break-all text-xs leading-relaxed text-muted-foreground">
                  {info.userDataPath}
                </code>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 shrink-0"
                  aria-label={copied === 'data' ? t('settings.aboutCopied') : t('settings.aboutCopyDataDirectory')}
                  onClick={() => void copyText(info.userDataPath, 'data')}
                >
                  {copied === 'data' ? <Check /> : <Copy />}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 shrink-0"
                  aria-label={t('settings.aboutOpenDataDirectory')}
                  onClick={() => void revealUserData()}
                >
                  <FolderOpen />
                </Button>
              </div>
            </SettingRow>
            <SettingRow label={t('settings.aboutDiagnostics')} hint={t('settings.aboutDiagnosticsHint')}>
              <Button variant="outline" size="sm" onClick={() => void copyText(appDiagnostics(info), 'diagnostics')}>
                {copied === 'diagnostics' ? <Check /> : <Copy />}
                {copied === 'diagnostics' ? t('settings.aboutCopied') : t('settings.aboutCopyDiagnostics')}
              </Button>
            </SettingRow>
          </SettingGroup>

          <SettingGroup title={t('settings.aboutLegal')}>
            <SettingRow label={t('settings.aboutLicense')}>
              <Button variant="ghost" size="sm" onClick={() => void openLegalDocument('license')}>
                <FileText />
                {info.license} License
              </Button>
            </SettingRow>
            <SettingRow label={t('settings.aboutThirdPartyNotices')}>
              <Button variant="ghost" size="sm" onClick={() => void openLegalDocument('thirdPartyNotices')}>
                <FileText />
                {t('settings.aboutViewNotices')}
              </Button>
            </SettingRow>
            <SettingRow label={t('settings.aboutCopyright')}>
              <span className="text-[13px] text-muted-foreground">{info.copyright}</span>
            </SettingRow>
          </SettingGroup>
        </>
      )}
    </div>
  );
}
