import petrolStation from './art/petrol-station.webp';
import goldShop from './art/gold-shop.webp';

/**
 * The 3D pictures of a petrol station and a gold shop: Qasa's own models (the scripts are with the website's, in
 * tools/blender), with a clear background so they sit on a light or a dark card. Decoration only: the title beside
 * the picture says what the page is, so a screen reader passes over it.
 */
export type ShopPictureName = 'petrolStation' | 'goldShop';
const PICTURES: Record<ShopPictureName, string> = { petrolStation, goldShop };

export function ShopPicture({ name }: { name: ShopPictureName }) {
  return <img className="shop-picture" src={PICTURES[name]} width={280} height={210} alt="" aria-hidden="true" draggable={false} />;
}
