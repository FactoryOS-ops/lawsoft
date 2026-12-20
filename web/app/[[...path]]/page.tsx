import App from '../../components/App';
export default async function Page({ params }: { params: Promise<{ path?: string[] }> }) { return <App path={(await params).path ?? []} />; }
