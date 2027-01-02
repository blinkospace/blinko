import { expect, test } from 'bun:test';
import { withoutInlineImages } from '../src/lib/fileUrl';

const endpoint = 'https://blinko.example/';
const image = (preview: string) => ({ preview, previewType: 'image' });

test('only inline images are removed from the gallery, preserving attachment order', () => {
  const photos = Array.from({ length: 7 }, (_, index) => image(`/api/file/${index}.png`));
  const document = { preview: '/api/file/doc.pdf', previewType: 'other' };
  const files = [...photos, document];
  const sources = [...photos.slice(0, 6), document].map(file => file.preview);
  expect(withoutInlineImages(files, sources, endpoint)).toEqual([photos[6], document]);
  expect(withoutInlineImages(files, [], endpoint)).toEqual([...photos, document]);
});

test('matches local and S3 images despite encoding, query strings and fragments', () => {
  const files = [image('/api/file/图.png?width=300'), image('/api/s3file/my photo.jpg')];
  const sources = ['https://blinko.example/api/file/%E5%9B%BE.png#section', '/api/s3file/my%20photo.jpg?thumbnail=true'];
  expect(withoutInlineImages(files, sources, endpoint)).toEqual([]);
});

test('unrelated origins, storage routes and malformed URLs do not hide attachments', () => {
  const files = [image('/api/file/a.png'), image('/api/file/b.png'), image('/api/file/%zz.png'), image('/a.png')];
  const sources = ['https://other.example/api/file/a.png', '/api/s3file/b.png', '/api/file/%zz.png', '/a.png', 'http://['];
  expect(withoutInlineImages(files, sources, endpoint)).toEqual(files);
});
