import {
  File,
  FileArchive,
  FileCode2,
  FileImage,
  FileJson2,
  FileText,
} from 'lucide-react';

export function fileIcon(name: string): typeof File {
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  if (['md', 'mdx', 'txt', 'log', 'rst'].includes(extension)) return FileText;
  if (['json', 'jsonc', 'yaml', 'yml', 'toml', 'xml', 'ini'].includes(extension)) return FileJson2;
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'html', 'css', 'scss', 'py', 'rs', 'go', 'java', 'c', 'cpp', 'h', 'sh', 'ps1'].includes(extension)) return FileCode2;
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'avif', 'bmp'].includes(extension)) return FileImage;
  if (['zip', 'gz', 'tar', '7z', 'rar'].includes(extension)) return FileArchive;
  return File;
}
