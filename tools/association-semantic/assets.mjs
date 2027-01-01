/** Pinned public files only. No model hub client, remote code or mutable revision. */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const source =
  'https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/75c43b069aac4d136ba6bc1122f995fedcfd2781/';
export const files = [
  {
    name: 'model.onnx',
    path: 'onnx/model.onnx',
    bytes: 94851877,
    sha256: '69a0b846f4f116b5e6aabf9546ea6754d02264f3211a13a1bd69b31b8040749a',
  },
  {
    name: 'tokenizer.json',
    path: 'tokenizer.json',
    bytes: 439125,
    sha256: '48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26',
  },
  {
    name: 'tokenizer_config.json',
    path: 'tokenizer_config.json',
    bytes: 367,
    sha256: 'e6f3b96db926a37d4039995fbf5ad17de158dfb8f6343d607e4dbaad18d75f5a',
  },
];

export function verify(file, data) {
  if (data.length !== file.bytes || createHash('sha256').update(data).digest('hex') !== file.sha256)
    throw new Error('unexpected model asset');
  return data;
}

export function readAsset(dir, file) {
  const path = join(dir, file.name);
  const stat = statSync(path);
  if (!stat.isFile() || stat.size !== file.bytes) throw new Error('missing model asset');
  return verify(file, readFileSync(path));
}
