import Link from "next/link";

export type AiTagMenuItem = { title: string; description: string; href: string | null };

/** AI meme tagging pages (humor tags, Writing for Sidechat, the tagging admin) gathered in one dropdown. */
export function AiTagMenu({ items, label = "AI tag tools" }: { items: AiTagMenuItem[]; label?: string }) {
  return (
    <details className="group">
      <summary className="app-button inline-flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition marker:content-none">
        {label}
        <span className="text-xs transition group-open:rotate-180" aria-hidden="true">
          &#9660;
        </span>
      </summary>
      {/* In the page flow, not a floating popover, so it never covers images or captions. */}
      <ul className="app-card mt-2 grid w-full min-w-64 gap-2 rounded-xl p-3 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((item) => (
          <li key={item.title}>
            {item.href ? (
              <Link href={item.href} className="app-button block rounded-lg px-3 py-2 text-sm transition">
                <span className="block font-medium">{item.title}</span>
                <span className="app-muted mt-0.5 block text-xs">{item.description}</span>
              </Link>
            ) : (
              <span className="app-button block cursor-not-allowed rounded-lg px-3 py-2 text-sm opacity-60">
                <span className="block font-medium">{item.title}</span>
                <span className="app-muted mt-0.5 block text-xs">{item.description}</span>
              </span>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
