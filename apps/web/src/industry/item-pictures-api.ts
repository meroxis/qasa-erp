import type { LibrarySource, Names, PictureSource } from '@qasa/core';
import { request } from '../api.ts';
import type { ImageMime, ItemImageSource } from './media-api.ts';

/** Items without a picture and the pictures found for them (packages/server/src/item-pictures.ts). */

export interface PictureItem { id: string; code: string; name: Names; barcode: string | null; publicBarcode: boolean }
export interface PictureCan { barcode: boolean; name: boolean; sample: boolean }
export interface MissingPage { total: number; items: PictureItem[]; next: string | null; can: PictureCan }
/** `active` false: switched off, so neither in the list nor in the number */
export interface ScannedItem { found: boolean; code: string; item?: PictureItem & { hasPicture: boolean; active: boolean } }
export interface FoundPicture {
  id: string;
  by: 'barcode' | 'name';
  title: string | null;
  source: PictureSource | null; licence: string | null; author: string | null; page: string | null;
  credit: string | null;
}
export type NoPictureReason = 'off' | 'no_barcode' | 'own' | 'not_found' | 'no_picture' | 'words' | 'busy' | 'library_busy' | 'used_up' | 'unreachable';
export interface PictureAnswer { itemId: string; pictures: FoundPicture[]; reason?: NoPictureReason; left?: number }
export interface SavedPicture { itemId: string; updatedAt: string; source?: ItemImageSource }

export const itemPicturesApi = {
  missing: (q: string, after?: string | null, limit?: number) => {
    const query = new URLSearchParams();
    if (q.trim()) query.set('q', q.trim());
    if (after) query.set('after', after);
    if (limit !== undefined) query.set('limit', String(limit));
    return request<MissingPage>('GET', `/api/item-pictures/missing?${query.toString()}`);
  },
  scan: (code: string) => request<ScannedItem>('GET', `/api/item-pictures/scan?code=${encodeURIComponent(code)}`),
  look: (itemId: string, code?: string | null) => request<PictureAnswer>('POST', '/api/item-pictures/look', { itemId, ...(code ? { code } : {}) }),
  search: (itemId: string, words: string, library: LibrarySource) => request<PictureAnswer>('POST', '/api/item-pictures/search', { itemId, words, library }),
  found: (id: string) => request<{ id: string; mime: ImageMime; data: string }>('GET', `/api/item-pictures/found/${encodeURIComponent(id)}`),
  use: (itemId: string, pictureId: string, replace: boolean) => request<SavedPicture>('POST', '/api/item-pictures/use', { itemId, pictureId, ...(replace ? { replace } : {}) })
};
