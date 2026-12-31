import { archivedRecord } from './derive.ts';
import { useRoute } from './hash.ts';
import { RelScope, soleProject } from './relname.ts';
import { Shell } from './Shell.tsx';
import { useStore } from './store.tsx';
import { Roadmap } from './views/Roadmap.tsx';
import { RoadmapR3 } from './views/RoadmapR3.tsx';
import { Initiatives } from './views/Initiatives.tsx';
import { InitiativePage } from './views/InitiativePage.tsx';
import History from './views/History.tsx';
import { Work } from './views/Work.tsx';
import { Bugs } from './views/Bugs.tsx';
import { Decisions } from './views/Decisions.tsx';
import { Evidence } from './views/Evidence.tsx';
import { Archive } from './views/Archive.tsx';
import { RecordPage } from './views/RecordPage.tsx';
import { CommentsPage } from './views/r4comments.tsx';
import { FeaturesPage } from './views/r4features.tsx';
import { ResearchPageView } from './views/r4research.tsx';
import { JumpPage, MorePage, PhonePage } from './phone.tsx';
import { R3Provider } from './r3ctx.tsx';
import { DialogHost } from './r3dialogs.tsx';

function Views() {
  const route = useRoute();
  const { state: s, ro } = useStore();
  // A record opens where it lives; an item or an archived record is a page of its own.
  if (route.page === 'more') return <MorePage />;
  if (route.page === 'changes') return <History />;
  if (route.page === 'jump') return <JumpPage />;
  if (route.page === 'phone') return <PhonePage />;
  if (route.page === 'initiative') return <InitiativePage />;
  if (route.page || (s && archivedRecord(route, s))) return <RecordPage route={route} />;
  return (
    <>
      {/* a snapshot has no graph to read the new boards from */}
      {route.view === 'roadmap' && (ro ? <Roadmap /> : <RoadmapR3 />)}
      {route.view === 'initiatives' && <Initiatives />}
      {route.view === 'history' && <History />}
      {route.view === 'work' && <Work />}
      {route.view === 'bugs' && (
        <RelScope.Provider value={soleProject((s?.config.reference_checkouts ?? []).map((c) => c.release))}>
          <Bugs />
        </RelScope.Provider>
      )}
      {route.view === 'decisions' && <Decisions />}
      {route.view === 'evidence' && <Evidence />}
      {route.view === 'archive' && <Archive />}
      {route.view === 'features' && <FeaturesPage />}
      {route.view === 'research' && <ResearchPageView />}
      {route.view === 'comments' && <div className="r3"><CommentsPage /></div>}
    </>
  );
}

export function App() {
  return (
    <R3Provider>
      <Shell>
        <Views />
      </Shell>
      <DialogHost />
    </R3Provider>
  );
}
