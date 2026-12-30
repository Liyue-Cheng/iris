import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, FolderSearch, ImageIcon, ZoomIn, ZoomOut } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@renderer/components/ui/dialog';
import { readAssetImage } from '@renderer/lib/asset-actions';
import { AssetOpenButton } from './AssetOpenButton';
import { type AssetRow, formatBytes } from './model';

const pending = new Set<() => Promise<void>>();
let reading = 0;

function pump(): void {
  while (reading < 3 && pending.size) {
    const next = pending.values().next().value!;
    pending.delete(next);
    reading++;
    // async-boundary: handled by each queued decoder's inline fallback.
    void next().finally(() => { reading--; pump(); });
  }
}

/** Keep the full original out of the thumbnail list. Only decode visible items. */
async function thumbnail(source: Blob): Promise<Blob> {
  const url = URL.createObjectURL(source);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 480 / Math.max(image.naturalWidth, image.naturalHeight));
    if (scale === 1) return source;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>(resolve => canvas.toBlob(result => resolve(result ?? source), 'image/webp', 0.88));
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function AssetImage({ row, full = false, onSize }: {
  row: AssetRow;
  full?: boolean;
  onSize?: (width: number, height: number) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const host = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(full);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const { docPath, targetPath, childPath } = row.request;

  useEffect(() => {
    if (full || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting), { rootMargin: '140px' });
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, [full]);

  useEffect(() => {
    setFailed(false);
    setUrl(null);
    if (!visible) return;
    let alive = true;
    let objectUrl: string | null = null;
    const read = async () => {
      try {
        const { bytes, mimeType } = await readAssetImage({ docPath, targetPath, childPath });
        if (!alive) return;
        const original = new Blob([new Uint8Array(bytes)], { type: mimeType });
        const blob = full ? original : await thumbnail(original);
        if (!alive) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      } catch {
        if (alive) setFailed(true);
      }
    };
    if (full) {
      // async-boundary: handled by read() through the visible preview fallback.
      void read();
    }
    else { pending.add(read); pump(); }
    return () => {
      alive = false;
      pending.delete(read);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [docPath, targetPath, childPath, row.entry.modifiedAt, row.entry.size, visible, full]);

  return <span className={full ? 'asset-full-image' : 'asset-icon asset-image'} ref={host}>
    {url && !failed ? <img src={url} alt={full ? row.title : ''} draggable={false} onError={() => setFailed(true)}
      onLoad={event => onSize?.(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)} />
      : full ? <span role="status">{failed ? t('assets.imageFailed') : t('assets.loading')}</span> : <ImageIcon />}
  </span>;
}

export function ImagePreview({ images, id, onChange, onOpen, onReveal, busy, error }: {
  images: AssetRow[];
  id: string;
  onChange: (id: string | null) => void;
  onOpen: (row: AssetRow) => void;
  onReveal: (row: AssetRow) => void;
  busy: boolean;
  error: string | null;
}): JSX.Element | null {
  const { t } = useTranslation();
  const [zoomed, setZoomed] = useState(false);
  const [size, setSize] = useState<{ id: string; width: number; height: number } | null>(null);
  const index = images.findIndex(row => row.id === id);
  const row = images[index];
  if (!row) return null;
  const move = (delta: number) => {
    setZoomed(false);
    onChange(images[(index + delta + images.length) % images.length]!.id);
  };
  return <Dialog open onOpenChange={open => { if (!open) onChange(null); }}>
    <DialogContent className="asset-viewer flex flex-col gap-0 p-0 overflow-hidden" aria-describedby={undefined}
      onKeyDown={event => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat && !busy) onOpen(row);
        }
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          event.stopPropagation();
          move(event.key === 'ArrowLeft' ? -1 : 1);
        }
      }}>
      <DialogTitle className="truncate text-sm">{row.title}</DialogTitle>
      <button type="button" className="asset-canvas" data-zoomed={zoomed}
        aria-label={zoomed ? t('assets.fit') : t('assets.actual')} onClick={() => setZoomed(!zoomed)}>
        <AssetImage row={row} full key={id} onSize={(width, height) => setSize({ id, width, height })} />
      </button>
      {error && <div className="asset-viewer-error" role="alert">{error}</div>}
      <div className="asset-viewer-tools">
        <span>{[formatBytes(row.entry.size), size?.id === id && t('assets.dimensions', size)]
          .filter(Boolean).join('  ·  ')}</span>
        <button type="button" disabled={images.length === 1} onClick={() => move(-1)} aria-label={t('assets.previous')}><ChevronLeft /></button>
        <span aria-live="polite">{index + 1} / {images.length}</span>
        <button type="button" disabled={images.length === 1} onClick={() => move(1)} aria-label={t('assets.next')}><ChevronRight /></button>
        <div>
          <button type="button" onClick={() => setZoomed(!zoomed)} aria-label={zoomed ? t('assets.fit') : t('assets.actual')}>
            {zoomed ? <ZoomOut /> : <ZoomIn />}
          </button>
          <button type="button" onClick={() => onReveal(row)} aria-label={t('assets.reveal')}><FolderSearch /></button>
          <AssetOpenButton row={row} kind="open" full busy={busy} onClick={() => onOpen(row)} />
        </div>
      </div>
    </DialogContent>
  </Dialog>;
}
