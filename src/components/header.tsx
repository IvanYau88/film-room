import Link from "next/link";

const links = [
  { href: "/", label: "Films" },
  { href: "/players", label: "Team" },
];

export function Header() {
  return (
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex h-14 w-full max-w-7xl items-center justify-between px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2 text-lg font-semibold tracking-tight">
          <span aria-hidden className="grid size-6 place-items-center rounded-full bg-turf text-turf-ink">
            <span className="size-2 rounded-full border-2 border-turf-ink" />
          </span>
          Film Room
        </Link>
        <nav className="flex items-center gap-1" aria-label="Main">
          {links.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className="rounded-lg px-3 py-2 text-sm font-medium text-soft hover:bg-surface-2 hover:text-ink"
            >
              {l.label}
            </Link>
          ))}
        </nav>
      </div>
    </header>
  );
}
