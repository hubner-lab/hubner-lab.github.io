// The photos of the Gallery, for its page and the pictures it names: the newest day first.
import path from 'node:path';
import { getCollection } from 'astro:content';

export async function photos() {
  const entries = await getCollection('gallery');
  return entries
    .map(({ id, data }) => ({ ...data, key: data.item ?? id, day: data.date.toISOString().slice(0, 10) }))
    .sort((a, b) => b.day.localeCompare(a.day) || a.key.localeCompare(b.key));
}

/** The file of a photo: its path as the front matter writes it, from the folder of the entries. */
export const photoFile = (photo: { photo: string }) => path.resolve('src/content/gallery', photo.photo);
