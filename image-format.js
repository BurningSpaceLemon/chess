// Fixed per-event payload; total image size is independent of the packet size.
// A 64 MiB defensive ceiling protects browsers from hostile manifests and quota exhaustion.
export const CHUNK_BYTES=4096, GROUP_SIZE=64, MAX_IMAGE_BYTES=64*1024*1024, IMAGE_KIND=7812;
export const IMAGE_MIMES=['image/jpeg','image/webp','image/png'];
export const hex64=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
export function validManifest(m){
 return Boolean(m&&m.v===1&&hex64(m.id)&&hex64(m.hash)&&IMAGE_MIMES.includes(m.mime)&&Number.isSafeInteger(m.size)&&m.size>0&&m.size<=MAX_IMAGE_BYTES&&m.count===Math.ceil(m.size/CHUNK_BYTES));
}
export function packetLength(m,index){return Math.min(CHUNK_BYTES,m.size-index*CHUNK_BYTES);}
