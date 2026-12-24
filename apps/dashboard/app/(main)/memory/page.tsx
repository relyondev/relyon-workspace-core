import { MemoryBrowser } from '@/components/memory';
import { ModulePage } from '@/components/module-page';

export default function Page() {
  return (
    <>
      <ModulePage menu="memory" title="Memory" />
      <MemoryBrowser />
    </>
  );
}
