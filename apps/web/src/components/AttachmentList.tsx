import type { AttachmentItem } from '@am/shared';
import { FileSpreadsheet, FileText, Folder, Image as ImageIcon, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { withAuthTokenUrl } from '../api';
import { formatBytes } from '../attachments';

interface Props {
  items: AttachmentItem[];
  onRemove?: (id: string) => void;
  compact?: boolean;
}

export function AttachmentList({ items, onRemove, compact = false }: Props) {
  const [lightboxImg, setLightboxImg] = useState<AttachmentItem | null>(null);

  useEffect(() => {
    if (!lightboxImg) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setLightboxImg(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxImg]);

  if (items.length === 0) return null;

  return (
    <>
      <div className={`flex flex-wrap gap-2 ${compact ? 'mb-2' : 'mt-2.5'}`}>
        {items.map((item) => {
          const isImg = item.kind === 'image' && item.previewUrl;
          return (
            <div
              key={item.id}
              title={`本机路径：${item.storedPath}`}
              className="group relative flex max-w-xs items-center gap-2 rounded-xl border border-am-border bg-am-surface px-2.5 py-1.5 text-xs shadow-2xs"
            >
              {isImg ? (
                <button
                  type="button"
                  onClick={() => setLightboxImg(item)}
                  className="h-9 w-9 shrink-0 overflow-hidden rounded-lg border border-am-border bg-am-subtle"
                >
                  <img
                    src={withAuthTokenUrl(item.previewUrl)}
                    alt={item.name}
                    className="h-full w-full object-cover transition-transform duration-150 group-hover:scale-105"
                  />
                </button>
              ) : (
                <div
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                    item.kind === 'spreadsheet'
                      ? 'bg-am-ok-soft text-am-ok'
                      : item.kind === 'folder'
                        ? 'bg-am-warn-soft text-am-warn'
                        : 'bg-am-subtle text-am-soft'
                  }`}
                >
                  {item.kind === 'spreadsheet' && <FileSpreadsheet className="h-4 w-4" />}
                  {item.kind === 'folder' && <Folder className="h-4 w-4" />}
                  {item.kind === 'image' && <ImageIcon className="h-4 w-4" />}
                  {item.kind === 'file' && <FileText className="h-4 w-4" />}
                </div>
              )}

              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold text-am-ink">{item.name}</div>
                <div className="am-tabular truncate text-[10px] text-am-muted">
                  {item.kind === 'folder'
                    ? `${item.fileCount ?? 0} 个文件 · ${formatBytes(item.size)}`
                    : formatBytes(item.size)}
                </div>
              </div>

              {onRemove && (
                <button
                  type="button"
                  onClick={() => onRemove(item.id)}
                  className="ml-0.5 rounded-full p-1 text-am-muted hover:bg-am-danger-soft hover:text-am-danger"
                  title="移除附件"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {lightboxImg && lightboxImg.previewUrl && (
        <div
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setLightboxImg(null);
          }}
          className="am-modal-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-am-backdrop p-6 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="am-modal-panel-enter relative max-h-[90vh] max-w-4xl overflow-hidden rounded-2xl border border-am-border-strong bg-am-popover p-3 shadow-am-popover"
          >
            <div className="mb-2 flex items-center justify-between px-2 text-xs text-am-soft">
              <span className="truncate font-semibold text-am-ink">{lightboxImg.name}</span>
              <button
                type="button"
                onClick={() => setLightboxImg(null)}
                className="rounded-lg p-1 hover:bg-am-subtle"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <img
              src={withAuthTokenUrl(lightboxImg.previewUrl)}
              alt={lightboxImg.name}
              className="max-h-[78vh] w-auto rounded-xl object-contain"
            />
          </div>
        </div>
      )}
    </>
  );
}
