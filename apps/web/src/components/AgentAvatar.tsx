import type { AgentConfig } from '@am/shared';
import { Terminal } from 'lucide-react';

interface Props {
  agent?: Pick<AgentConfig, 'name' | 'slug' | 'command' | 'avatarColor' | 'icon'>;
  nameFallback?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  /** 是否在右下角显示运行中松绿呼吸圆点 */
  working?: boolean;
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

const SIZE_CLASSES: Record<NonNullable<Props['size']>, { box: string; svg: string; dot: string }> = {
  xs: { box: 'h-5 w-5 rounded-[6px]', svg: 'h-3.5 w-3.5', dot: 'h-1.5 w-1.5 -right-0.5 -bottom-0.5' },
  sm: { box: 'h-7 w-7 rounded-[8px]', svg: 'h-4 w-4', dot: 'h-2 w-2 -right-0.5 -bottom-0.5' },
  md: { box: 'h-8 w-8 rounded-[10px]', svg: 'h-4.5 w-4.5', dot: 'h-2.5 w-2.5 -right-0.5 -bottom-0.5' },
  lg: { box: 'h-10 w-10 rounded-[12px]', svg: 'h-5.5 w-5.5', dot: 'h-2.5 w-2.5 -right-0.5 -bottom-0.5' },
};

/** 自适应纯白/深色模式的高对比品牌墨色 */
const BRAND_INK: Record<BrandKey, string> = {
  codex: 'text-[#107C5A] dark:text-[#34D399]',
  antigravity: 'text-[#5B4BC4] dark:text-[#A78BFA]',
  muse: 'text-[#B45309] dark:text-[#FBBF24]',
  grok: 'text-[#1E293B] dark:text-[#E2E8F0]',
  claude: 'text-[#C2512D] dark:text-[#FB923C]',
  gemini: 'text-[#2563EB] dark:text-[#60A5FA]',
  custom: 'text-[#475569] dark:text-[#94A3B8]',
};

/** OpenAI / Codex 六瓣花结图形 */
function CodexLogo({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M21.2 10.1a5.4 5.4 0 0 0-.47-4.44 5.5 5.5 0 0 0-5.9-2.64A5.4 5.4 0 0 0 10.76 1.2a5.5 5.5 0 0 0-5.24 3.8 5.4 5.4 0 0 0-3.61 2.63 5.5 5.5 0 0 0 .68 6.45 5.4 5.4 0 0 0 .47 4.44 5.5 5.5 0 0 0 5.9 2.64 5.4 5.4 0 0 0 4.07 1.82 5.5 5.5 0 0 0 5.24-3.8 5.4 5.4 0 0 0 3.61-2.63 5.5 5.5 0 0 0-.68-6.45Z"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <path
        d="M12 7.2 16.15 9.6v4.8L12 16.8l-4.15-2.4V9.6L12 7.2Z"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinejoin="round"
      />
      <path
        d="M12 7.2V2.6M16.15 9.6l4-2.3M16.15 14.4l4 2.3M12 16.8v4.6M7.85 14.4l-4 2.3M7.85 9.6l-4-2.3"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Antigravity 悬浮星轨图形 */
function AntigravityLogo({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M5.5 18.8C7.6 13.3 9.7 5.2 12 5.2s4.4 8.1 6.5 13.6"
        stroke="currentColor"
        strokeWidth="2.15"
        strokeLinecap="round"
      />
      <path
        d="M3.2 14.3c4.2-2.6 12.6-4.7 17.6-2.5"
        stroke="#B8522A"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
      <circle cx="17.8" cy="6.2" r="1.65" fill="#B8522A" />
    </svg>
  );
}

/** Muse 灵感音韵图形 */
function MuseLogo({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M4.5 18.5V7.8c0-.9 1.1-1.3 1.7-.7l5.8 5.9 5.8-5.9c.6-.6 1.7-.2 1.7.7v10.7"
        stroke="currentColor"
        strokeWidth="2.1"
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

/** Grok 斜杠星环图形 */
function GrokLogo({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="7.5" stroke="currentColor" strokeWidth="2" />
      <path d="M5.2 18.8 18.8 5.2" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="16.8" cy="16.2" r="1.45" fill="currentColor" />
    </svg>
  );
}

/** Claude 放射星芒图形 */
function ClaudeLogo({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M12 2.8v18.4M2.8 12h18.4M5.5 5.5l13 13M18.5 5.5l-13 13M8.4 3.6l7.2 16.8M20.4 8.4 3.6 15.6"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
      />
      <circle cx="12" cy="12" r="2.1" fill="currentColor" />
    </svg>
  );
}

/** Gemini 四角星辉图形 */
function GeminiLogo({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M12 2.5C13.3 8.2 15.8 10.7 21.5 12c-5.7 1.3-8.2 3.8-9.5 9.5-1.3-5.7-3.8-8.2-9.5-9.5 5.7-1.3 8.2-3.8 9.5-9.5Z"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * 统一的书房白瓷质感 CLI 品牌头像（自动识别 Codex / Antigravity / Muse / Grok / Claude / Gemini）
 */
export function AgentAvatar({ agent, nameFallback, size = 'md', working = false }: Props) {
  const brand = detectBrand(agent, nameFallback);
  const s = SIZE_CLASSES[size];

  return (
    <div
      className={`relative flex shrink-0 items-center justify-center border border-am-border bg-am-surface shadow-2xs ${s.box} ${BRAND_INK[brand]}`}
      title={agent?.name ?? nameFallback}
    >
      {brand === 'codex' && <CodexLogo className={s.svg} />}
      {brand === 'antigravity' && <AntigravityLogo className={s.svg} />}
      {brand === 'muse' && <MuseLogo className={s.svg} />}
      {brand === 'grok' && <GrokLogo className={s.svg} />}
      {brand === 'claude' && <ClaudeLogo className={s.svg} />}
      {brand === 'gemini' && <GeminiLogo className={s.svg} />}
      {brand === 'custom' && <Terminal className={s.svg} />}
      {working && (
        <span
          className={`absolute rounded-full bg-am-ok ring-2 ring-am-canvas ${s.dot}`}
          aria-hidden="true"
        />
      )}
    </div>
  );
}
