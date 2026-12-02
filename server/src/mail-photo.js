import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

// Deployment serves assets from /opt/artems-carbon/site.
// In a source checkout the same asset lives at repository root.
export function resolveLessonPhotoPath({
  override=process.env.EMAIL_LESSON_PHOTO_PATH,
  sitePath='/opt/artems-carbon/site/5.jpg',
  repositoryPath=fileURLToPath(new URL('../../5.jpg',import.meta.url))
}={}){
  return [override,sitePath,repositoryPath]
    .filter(Boolean)
    .find(path=>existsSync(path))??null;
}

// Include the same project photo for lessons and the 10 RUB digital promo.
// Ordinary merchandise emails retain their original layout.
export function shouldAttachProjectPhoto(items){
 return Array.isArray(items)&&items.some(item=>
  item.sku==='video_lesson'||item.sku==='promo_carbon_care');
}
