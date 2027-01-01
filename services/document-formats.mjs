import { extname } from 'node:path';

export const textTypes = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.tsv',
  '.json',
  '.log',
  '.tex',
  '.yaml',
  '.yml',
]);

export function supportedDocument(name) {
  const extension = extname(name).toLowerCase();
  return textTypes.has(extension) || ['.pdf', '.docx', '.pptx'].includes(extension);
}
