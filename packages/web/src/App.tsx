import { Scene } from './scene/Scene.tsx';
import { useStore } from './store.ts';
import { Feed, HubPanel, Legend, ListView, OverviewPanel, SidePanel, Timeline, TopBar } from './ui/panels.tsx';

export function App() {
  const view = useStore((s) => s.view);
  const selected = useStore((s) => s.selected);
  const sideWide = useStore((s) => s.sideWide);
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
