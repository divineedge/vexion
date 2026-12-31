import TemplatesPanel from '@/components/marketing/TemplatesPanel';

export default function TemplatesPage() {
  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Templates</h1>
        <p className="text-muted-foreground mt-1">
          Edit, duplicate, and test SMS and email broadcast and communication templates.
        </p>
      </div>
      <TemplatesPanel />
    </div>
  );
}
