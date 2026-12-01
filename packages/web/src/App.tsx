import { useEffect } from 'react';
import { Scene } from './scene/Scene.tsx';
import { useStore } from './store.ts';
import { Feed, HubPanel, Legend, ListView, OverviewPanel, SidePanel, Timeline, TopBar } from './ui/panels.tsx';

const BASE_TITLE = document.title || 'Agent PM';

export function App() {
  const view = useStore((s) => s.view);
  const selected = useStore((s) => s.selected);
  const sideWide = useStore((s) => s.sideWide);
  // 分頁標題帶上「要人處理」的數量（待 review + 受阻），切到別的分頁也看得到
  const attention = useStore((s) => Object.values(s.tasks).filter((t) => t.state === 'in_review' || t.state === 'blocked').length);
  useEffect(() => {
    document.title = attention ? `(${attention}) ${BASE_TITLE}` : BASE_TITLE;
  }, [attention]);
  return (
    <div className={`app ${selected ? 'has-side' : ''} ${selected && sideWide ? 'side-wide' : ''}`}>
      <TopBar />
      {view === '3d' ? (
        <>
          <div className="stage">
            <Scene />
          </div>
          <Feed />
          {!selected && <OverviewPanel />}
          <div className="bottom">
            <Legend />
            <Timeline />
          </div>
        </>
      ) : (
        <ListView />
      )}
      <SidePanel />
      <HubPanel />
    </div>
  );
}
