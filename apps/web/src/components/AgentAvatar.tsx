import type { AgentConfig } from '@am/shared';
import { Terminal } from 'lucide-react';

interface Props {
  agent?: Pick<AgentConfig, 'name' | 'slug' | 'command' | 'avatarColor' | 'icon'>;
  nameFallback?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
}

type BrandKey = 'codex' | 'antigravity' | 'muse' | 'grok' | 'claude' | 'gemini' | 'custom';

function detectBrand(
  agent?: Pick<AgentConfig, 'name' | 'slug' | 'command'>,
  nameFallback?: string,
): BrandKey {
  const haystack = `${agent?.slug ?? ''} ${agent?.name ?? ''} ${agent?.command ?? ''} ${nameFallback ?? ''}`.toLowerCase();
  if (haystack.includes('codex') || haystack.includes('openai') || haystack.includes('chatgpt')) {
    return 'codex';
  }
  if (haystack.includes('antigravity') || haystack.includes('agy')) {
    return 'antigravity';
  }
  if (haystack.includes('muse')) {
    return 'muse';
  }
  if (haystack.includes('grok') || haystack.includes('xai')) {
    return 'grok';
  }
  if (haystack.includes('claude') || haystack.includes('anthropic')) {
    return 'claude';
  }
  if (haystack.includes('gemini')) {
    return 'gemini';
  }
  return 'custom';
}

const SIZE_CLASSES: Record<NonNullable<Props['size']>, { box: string; svg: string }> = {
  xs: { box: 'h-5 w-5 rounded-md', svg: 'h-3.5 w-3.5' },
  sm: { box: 'h-7 w-7 rounded-lg', svg: 'h-4 w-4' },
  md: { box: 'h-9 w-9 rounded-xl', svg: 'h-5 w-5' },
  lg: { box: 'h-11 w-11 rounded-2xl', svg: 'h-6 w-6' },
};

const BRAND_BG: Record<BrandKey, string> = {
  codex: 'bg-[#E9F8F2] border-[#BCEBD9] text-[#0D946F]',
  antigravity: 'bg-[#F2EEFF] border-[#D8CEFF] text-[#6C5CE7]',
  muse: 'bg-[#FEF5E2] border-[#F8DB9B] text-[#C97612]',
  grok: 'bg-[#EAF4FC] border-[#C2E1F7] text-[#1D5B8A]',
  claude: 'bg-[#FFF0E6] border-[#F6CCB0] text-[#D46535]',
  gemini: 'bg-[#EDF3FF] border-[#C9DBFE] text-[#3B6FD8]',
  custom: 'bg-[#F4ECE1] border-[#E3D5C3] text-[#8C6239]',
};

/** OpenAI / Codex 经典六瓣花结 Logo */
function CodexLogo({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M21.2 10.1a5.4 5.4 0 0 0-.47-4.44 5.5 5.5 0 0 0-5.9-2.64A5.4 5.4 0 0 0 10.76 1.2a5.5 5.5 0 0 0-5.24 3.8 5.4 5.4 0 0 0-3.61 2.63 5.5 5.5 0 0 0 .68 6.45 5.4 5.4 0 0 0 .47 4.44 5.5 5.5 0 0 0 5.9 2.64 5.4 5.4 0 0 0 4.07 1.82 5.5 5.5 0 0 0 5.24-3.8 5.4 5.4 0 0 0 3.61-2.63 5.5 5.5 0 0 0-.68-6.45Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path
        d="M12 7.2 16.15 9.6v4.8L12 16.8l-4.15-2.4V9.6L12 7.2Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M12 7.2V2.6M16.15 9.6l4-2.3M16.15 14.4l4 2.3M12 16.8v4.6M7.85 14.4l-4 2.3M7.85 9.6l-4-2.3"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Antigravity 悬浮星轨升力 Logo */
function AntigravityLogo({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="am-agy-grad" x1="3" y1="20" x2="21" y2="4" gradientUnits="userSpaceOnUse">
          <stop stopColor="#6C5CE7" />
          <stop offset="0.55" stopColor="#8E6CEF" />
          <stop offset="1" stopColor="#E07A48" />
        </linearGradient>
      </defs>
      <path
        d="M5.5 18.8C7.6 13.3 9.7 5.2 12 5.2s4.4 8.1 6.5 13.6"
        stroke="url(#am-agy-grad)"
        strokeWidth="2.3"
        strokeLinecap="round"
      />
      <path
        d="M3.2 14.3c4.2-2.6 12.6-4.7 17.6-2.5"
        stroke="url(#am-agy-grad)"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <circle cx="17.8" cy="6.2" r="1.7" fill="#E07A48" />
    </svg>
  );
}

/** Muse 灵感音韵与星辉 Logo */
function MuseLogo({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M4.5 18.5V7.8c0-.9 1.1-1.3 1.7-.7l5.8 5.9 5.8-5.9c.6-.6 1.7-.2 1.7.7v10.7"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M12 3.2l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** Grok 经典斜杠星环 Logo */
function GrokLogo({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="7.5" stroke="currentColor" strokeWidth="2.1" />
      <path d="M5.2 18.8 18.8 5.2" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" />
      <circle cx="16.8" cy="16.2" r="1.5" fill="currentColor" />
    </svg>
  );
}

/** Claude 温暖放射星芒 Logo */
function ClaudeLogo({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M12 2.8v18.4M2.8 12h18.4M5.5 5.5l13 13M18.5 5.5l-13 13M8.4 3.6l7.2 16.8M20.4 8.4 3.6 15.6"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
      <circle cx="12" cy="12" r="2.2" fill="currentColor" />
    </svg>
  );
}

/** Gemini 四角星辉 Logo */
function GeminiLogo({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="am-gem-grad" x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
          <stop stopColor="#3B82F6" />
          <stop offset="1" stopColor="#8B5CF6" />
        </linearGradient>
      </defs>
      <path
        d="M12 2.5C13.3 8.2 15.8 10.7 21.5 12c-5.7 1.3-8.2 3.8-9.5 9.5-1.3-5.7-3.8-8.2-9.5-9.5 5.7-1.3 8.2-3.8 9.5-9.5Z"
        fill="url(#am-gem-grad)"
      />
    </svg>
  );
}

/**
 * 统一的 CLI 品牌 Logo 头像组件（自动识别 Codex / Antigravity / Muse / Grok / Claude / Gemini）
 */
export function AgentAvatar({ agent, nameFallback, size = 'md' }: Props) {
  const brand = detectBrand(agent, nameFallback);
  const s = SIZE_CLASSES[size];

  return (
    <div
      className={`flex shrink-0 items-center justify-center border shadow-[0_2px_6px_rgba(120,85,50,0.08)] ${s.box} ${BRAND_BG[brand]}`}
      title={agent?.name ?? nameFallback}
    >
      {brand === 'codex' && <CodexLogo className={s.svg} />}
      {brand === 'antigravity' && <AntigravityLogo className={s.svg} />}
      {brand === 'muse' && <MuseLogo className={s.svg} />}
      {brand === 'grok' && <GrokLogo className={s.svg} />}
      {brand === 'claude' && <ClaudeLogo className={s.svg} />}
      {brand === 'gemini' && <GeminiLogo className={s.svg} />}
      {brand === 'custom' && <Terminal className={s.svg} />}
    </div>
  );
}
