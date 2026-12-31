// I-117: "Depends on and blocks" on a work item's page (docs/protocol.md). Read only: the links
// are made with `dragsilk depends`. The markup and classes are those of a bug's "Linked records" (RecordPage.tsx: Sec, LinkRow).
import { useEffect, useState } from 'react';
import { isFinished } from '../../../src/lib/ready-rule.ts';
import { gql } from '../graph.ts';
import { hashOf } from '../hash.ts';
import { useStore } from '../store.tsx';

interface Dep {
  id: string;
  title: string;
  stage: string;
  state: string;
  archived: boolean | null;
}
interface Deps {
  dependsOn: Dep[];
  blocks: Dep[];
}

const Q = `query($id: ID!) { works(where: { id: { eq: $id } }) { dependsOn { id title stage state archived } blocks { id title stage state archived } } }`;
const byId = (a: Dep, b: Dep): number => a.id.localeCompare(b.id);

function Row({ word, d }: { word: string; d: Dep }) {
  return (
    <li className="lk">
      <span className="lk-s">
        <span className="chip">{word}</span>
      </span>
      <span className="lk-t">
        <a href={hashOf('work', d.id)}>{d.title}</a>
        <span className="m">
          <span className="mono">{d.id}</span>
        </span>
      </span>
      <span className="lk-r">{isFinished(d) ? 'finished' : `${d.stage}, ${d.state}`}</span>
    </li>
  );
}

export function WorkDepsSection({ id }: { id: string }) {
  const { version } = useStore();
  const [d, setD] = useState<Deps | null>(null);
  useEffect(() => {
    let dead = false;
    gql<{ works: Deps[] }>(Q, { id }).then(
      (x) => !dead && setD(x.works[0] ?? null),
      () => !dead && setD(null),
    );
    return () => {
      dead = true;
    };
  }, [id, version]);
  if (!d || d.dependsOn.length + d.blocks.length === 0) return null;
  const open = d.dependsOn.filter((x) => !isFinished(x)).length;
  return (
    <section className="sec" aria-labelledby="s-deps">
      <div className="sec-h">
        <h2 className="ph" id="s-deps" tabIndex={-1}>
          Depends on and blocks
        </h2>
        <span className="n">{d.dependsOn.length + d.blocks.length}</span>
        <span className="sp" />
      </div>
      <div className="lks">
        {d.dependsOn.length > 0 && <p className="muted">{open === 0 ? 'Every work item this depends on has finished.' : `Waits for ${open} of the ${d.dependsOn.length} work items it depends on.`}</p>}
        <ul>
          {[...d.dependsOn].sort(byId).map((x) => (
            <Row key={`d-${x.id}`} word="depends on" d={x} />
          ))}
          {[...d.blocks].sort(byId).map((x) => (
            <Row key={`b-${x.id}`} word="blocks" d={x} />
          ))}
        </ul>
      </div>
    </section>
  );
}
