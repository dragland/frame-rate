import type { Metadata } from 'next';

// Next announces a client navigation to screen readers only when the title changes
export async function generateMetadata({ params }: { params: Promise<{ code: string }> }): Promise<Metadata> {
  const { code } = await params;
  return { title: `Frame Rate · ${code}` };
}

export default function SessionLayout({ children }: { children: React.ReactNode }) {
  return children;
}
