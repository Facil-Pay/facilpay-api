import { BadRequestException } from '@nestjs/common';

export const MAX_ATTACHMENT_SIZE = 5 * 1024 * 1024;
export const MAX_INVOICE_ATTACHMENT_SIZE = 10 * 1024 * 1024;

export function attachmentMime(content: Buffer): string {
  if (!content?.length || content.length > MAX_ATTACHMENT_SIZE) {
    throw new BadRequestException('Attachments must be between 1 byte and 5 MiB');
  }
  if (content.subarray(0, 5).toString('ascii') === '%PDF-' && content.subarray(-1024).includes(Buffer.from('%%EOF'))) return 'application/pdf';
  if (content.length >= 24 && content.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && content.subarray(12,16).toString('ascii') === 'IHDR') return 'image/png';
  if (content.length >= 4 && content[0] === 255 && content[1] === 216 && content[2] === 255 && content[content.length - 2] === 255 && content[content.length - 1] === 217) return 'image/jpeg';
  throw new BadRequestException('Only PDF, PNG and JPEG content is accepted');
}
