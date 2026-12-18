import type { ReactElement } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip';

export function AssetHint({ text, children }: { text: string; children: ReactElement }) {
  return <Tooltip>
    <TooltipTrigger asChild>{children}</TooltipTrigger>
    <TooltipContent className="max-w-[min(75vw,480px)] whitespace-pre-line break-words">{text}</TooltipContent>
  </Tooltip>;
}
