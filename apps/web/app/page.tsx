import { Dashboard } from '@/components/dashboard/Dashboard';

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const raw = params.import;
  const suggested = typeof raw === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(raw) ? raw : null;
  return <Dashboard suggestedProject={suggested} />;
}
