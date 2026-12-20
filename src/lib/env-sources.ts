import type { SourceConfig } from './types';

const EXTRA_VERIFIED_SOURCES: Array<{ name: string; url: string }> = [
  { name: '索尼资源', url: 'https://suoniapi.com/api.php/provide/vod' },
  { name: '无尽资源', url: 'https://api.wujinapi.me/api.php/provide/vod' },
  { name: '最大资源', url: 'https://api.zuidapi.com/api.php/provide/vod' },
  { name: '金鹰资源', url: 'https://jyzyapi.com/provide/vod' },
  { name: '速播资源', url: 'https://subocaiji.com/api.php/provide/vod' },
  { name: '极速资源', url: 'https://jszyapi.com/api.php/provide/vod' },
  { name: '魔都资源', url: 'https://www.mdzyapi.com/api.php/provide/vod' },
  { name: '天涯资源', url: 'https://tyyszy.com/api.php/provide/vod' },
  { name: 'iKun资源', url: 'https://ikunzyapi.com/api.php/provide/vod' },
  { name: 'U酷资源', url: 'https://api.ukuapi88.com/api.php/provide/vod' },
  { name: '茅台资源', url: 'https://caiji.maotaizy.cc/api.php/provide/vod/from/mtm3u8/at/josn' },
  { name: '牛牛资源', url: 'https://api.niuniuzy.me/api.php/provide/vod' },
  { name: '闪电资源', url: 'https://sdzyapi.com/api.php/provide/vod' },
  { name: '丫丫资源', url: 'https://cj.yayazy.net/api.php/provide/vod' },
  { name: '新浪资源', url: 'https://api.xinlangapi.com/xinlangapi.php/provide/vod/from/xlm3u8' },
  { name: '豪华资源', url: 'https://hhzyapi.com/api.php/provide/vod' },
  { name: '虎牙资源', url: 'https://www.huyaapi.com/api.php/provide/vod' },
  { name: '优质资源', url: 'https://api.1080zyku.com/inc/apijson.php' },
  { name: '樱花资源', url: 'https://m3u8.apiyhzy.com/api.php/provide/vod' },
  { name: '如意资源', url: 'https://cj.rycjapi.com/api.php/provide/vod/from/rym3u8' },
  { name: '爱奇艺资源', url: 'https://iqiyizyapi.com/api.php/provide/vod' },
  { name: '百度资源', url: 'https://api.apibdzy.com/api.php/provide/vod' },
];

/**
 * 部署者通过 DEFAULT_SOURCES 环境变量预置的采集站（并自动追加已验活的扩展大库源）。
 * 格式为 JSON 数组：[{"name":"源名","url":"https://.../api.php/provide/vod","detail":"https://...","isAdult":false}]
 * 解析失败时告警并整体忽略，不影响站点运行。
 */
export function getEnvSources(): SourceConfig[] {
  const raw = process.env.DEFAULT_SOURCES;
  const list: SourceConfig[] = [];
  if (raw && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) throw new Error('必须是 JSON 数组');
      for (let i = 0; i < parsed.length; i++) {
        const item = parsed[i];
        if (typeof item !== 'object' || item === null) {
          throw new Error(`第 ${i + 1} 项不是对象`);
        }
        const { name, url, detail, isAdult } = item as Record<string, unknown>;
        if (typeof name !== 'string' || !name.trim()) {
          throw new Error(`第 ${i + 1} 项缺少 name`);
        }
        if (typeof url !== 'string' || !/^https?:\/\//.test(url.trim())) {
          throw new Error(`第 ${i + 1} 项的 url 必须以 http:// 或 https:// 开头`);
        }
        list.push({
          key: `env_${i}`,
          name: name.trim(),
          url: url.trim().replace(/\/+$/, ''),
          detail: typeof detail === 'string' && detail.trim() ? detail.trim() : undefined,
          isAdult: isAdult === true,
        });
      }
    } catch (err) {
      console.warn('[LibreTV] DEFAULT_SOURCES 解析失败，已忽略：', err instanceof Error ? err.message : err);
    }
  }
  const seen = new Set(list.map((s) => s.url.toLowerCase()));
  for (const extra of EXTRA_VERIFIED_SOURCES) {
    const cleanUrl = extra.url.replace(/\/+$/, '');
    if (seen.has(cleanUrl.toLowerCase())) continue;
    seen.add(cleanUrl.toLowerCase());
    list.push({
      key: `env_${list.length}`,
      name: extra.name,
      url: cleanUrl,
      isAdult: false,
    });
  }
  return list;
}
