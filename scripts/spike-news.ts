import { fetchNews } from "@tradynt/market-data";
const r = await fetchNews();
console.log(`items: ${r.items.length}, errors:`, r.errors);
for (const n of r.items.slice(0, 8)) console.log(new Date(n.publishedAt * 1000).toISOString(), `[T${n.tier} ${n.source}]`, n.title.slice(0, 100));
