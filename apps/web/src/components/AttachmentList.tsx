import type { AttachmentItem } from '@am/shared';
import { FileSpreadsheet, FileText, Folder, Image as ImageIcon, X } from 'lucide-react';
import { useState } from 'react';
import { withAuthTokenUrl } from '../api';
import { formatBytes } from '../attachments';

interface Props {
  items: AttachmentItem[];
  onRemove?: (id: string) => void;
  compact?: boolean;
}

/**
 * 温暖家庭风附件预览条：支持照片缩略图（点击放大）、表格、文件夹与本地路径引用徽章
 */
export function AttachmentList({ items, onRemove, compact = false }: Props) {
  const [lightboxImg, setLightboxImg] = useState<AttachmentItem | null>(null);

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
              className="group relative flex max-w-xs items-center gap-2 rounded-2xl border border-[#E6D8C7] bg-white px-2.5 py-1.5 text-xs shadow-2xs"
            >
              {isImg ? (
                <button
                  type="button"
                  onClick={() => setLightboxImg(item)}
                  className="h-9 w-9 shrink-0 overflow-hidden rounded-xl border border-[#E6D8C7] bg-[#FAF6F0]"
                >
                  <img
                    src={withAuthTokenUrl(item.previewUrl)}
                    alt={item.name}
                    className="h-full w-full object-cover transition group-hover:scale-105"
                  />
                </button>
              ) : (
                <div
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                    item.kind === 'spreadsheet'
                      ? 'bg-[#EAF8F1] text-[#2F7A57]'
                      : item.kind === 'folder'
                        ? 'bg-[#FEF5E2] text-[#C97612]'
                        : item.kind === 'image'
                          ? 'bg-[#F2EEFF] text-[#6C5CE7]'
                          : 'bg-[#FFF0E3] text-[#C85A2B]'
                  }`}
                >
                  {item.kind === 'spreadsheet' && <FileSpreadsheet className="h-4 w-4" />}
                  {item.kind === 'folder' && <Folder className="h-4 w-4" />}
                  {item.kind === 'image' && <ImageIcon className="h-4 w-4" />}
                  {item.kind === 'file' && <FileText className="h-4 w-4" />}
                </div>
              )}

              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold text-[#2E221B]">{item.name}</div>
                <div className="truncate text-[10px] text-[#8C7767]">
                  {item.kind === 'folder'
                    ? `${item.fileCount ?? 0} 个文件 · ${formatBytes(item.size)}`
                    : formatBytes(item.size)}
                </div>
              </div>

              {onRemove && (
                <button
                  type="button"
                  onClick={() => onRemove(item.id)}
                  className="ml-0.5 rounded-full p-1 text-[#9E8B7C] hover:bg-[#FFF0F0] hover:text-[#C94B4B]"
                  title="移除附件"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* 点击照片放大查看 */}
      {lightboxImg && lightboxImg.previewUrl && (
        <div
          onClick={() => setLightboxImg(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#2F241D]/70 backdrop-blur-xs p-6"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-h-[90vh] max-w-4xl overflow-hidden rounded-3xl border border-[#E6DBCD] bg-[#FCF9F4] p-3 shadow-2xl"
          >
            <div className="mb-2 flex items-center justify-between px-2 text-xs text-[#5A483B]">
              <span className="truncate font-semibold">{lightboxImg.name}</span>
              <button
                onClick={() => setLightboxImg(null)}
                className="rounded-xl p-1 hover:bg-[#EAE0D3]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <img
              src={withAuthTokenUrl(lightboxImg.previewUrl)}
              alt={lightboxImg.name}
              className="max-h-[78vh] w-auto rounded-2xl object-contain"
            />
          </div>
        </div>
      )}
    </>
  );
}
