// Downloads Remotion's Chrome Headless Shell into packages/renderer/node_modules/.remotion (repo drive).
import { ensureBrowser } from '@remotion/renderer';
const r = await ensureBrowser({ logLevel: 'info' });
console.log(JSON.stringify(r));
