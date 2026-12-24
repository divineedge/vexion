import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from 'sonner';

type ChatWorkspace = { employees: Array<{ id: number; name: string; displayName?: string; jobRole?: string | null }> };

export default function AiChatPage() {
  const workspace = useQuery({
    queryKey: ['ai-chat'],
    queryFn: () => customFetch<ChatWorkspace>('/api/ai-chat'),
  });
  const employees = workspace.data?.employees ?? [];
  const [employeeId, setEmployeeId] = useState('');
  const [question, setQuestion] = useState('');
  const [reply, setReply] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const selected = employeeId || (employees[0] ? String(employees[0].id) : '');

  const ask = async () => {
    if (!selected) { toast.error('Add an AI employee first'); return; }
    setPending(true);
    setError('');
    try {
      const result = await customFetch<{ reply: string }>(`/api/ai-employees/${selected}/chat`, {
        method: 'POST',
        body: JSON.stringify({ question }),
      });
      setReply(result.reply);
    } catch (err) {
      const message = err instanceof Error ? err.message.replace(/^HTTP \d+ [^:]+:\s*/, '') : 'Something went wrong';
      setError(message);
      toast.error(message);
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="ai-chat-page">
      <Card>
        <CardHeader>
          <CardTitle>Ask AI</CardTitle>
          <CardDescription>
            Ask a simple question about jobs, notes, or the schedule. The AI can only read what that employee is allowed to view.
            It cannot see the program, keys, or admin tools, and it cannot change records from this chat.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {employees.length === 0 && <p className="text-sm text-muted-foreground">No AI employee is active yet.</p>}
          {employees.length > 0 && (
            <div className="space-y-1">
              <Label>AI employee</Label>
              <Select value={selected} onValueChange={setEmployeeId}>
                <SelectTrigger data-testid="ai-chat-employee"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {employees.map((employee: { id: number; name: string; displayName?: string; jobRole?: string | null }) => (
                    <SelectItem key={employee.id} value={String(employee.id)}>
                      {employee.displayName ?? employee.name}{employee.jobRole ? ` · ${employee.jobRole.replace(/_/g, ' ')}` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="ai-chat-question">Question</Label>
            <Textarea id="ai-chat-question" value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="What jobs are on the schedule tomorrow?" data-testid="ai-chat-question" />
          </div>
          <Button type="button" onClick={() => { void ask(); }} disabled={pending || !question.trim()} data-testid="ai-chat-ask">Ask</Button>
          {error && <p className="rounded-lg border p-3 text-sm text-destructive" data-testid="ai-chat-error">{error}</p>}
          {reply && <p className="whitespace-pre-wrap rounded-lg border p-3 text-sm" data-testid="ai-chat-reply">{reply}</p>}
        </CardContent>
      </Card>
    </div>
  );
}
