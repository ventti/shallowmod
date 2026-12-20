// Scene.org records enrich the catalogue while preserving each source's evidence.
const normalize = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const partyKey = name => normalize(name);
const competitionKey = name => normalize(name)
  .replace(/\b(?:competition|compo)\b/g, '').trim().replace(/^music tracked$/, 'tracked music');
const dateConflict = (a,b) => Boolean(a && b && a !== b && !a.startsWith(b + '-') && !b.startsWith(a + '-'));
const ranking = value => String(value ?? '').replace(/^(\d+)(?:st|nd|rd|th)$/i,'$1').trim();
const score = value => String(value ?? '').trim().replace(',', '.');

export function sceneOrgURL(path) {
  const segments = typeof path === 'string' ? path.slice(1).split('/') : [];
  return path?.startsWith?.('/parties/') && segments.every(segment => segment && segment !== '.' && segment !== '..')
    ? 'https://files.scene.org/view/' + segments.map(encodeURIComponent).join('/')
    : '';
}

function identity(result) {
  return JSON.stringify([partyKey(result.party), competitionKey(result.name)]);
}

export function enrichFromSceneOrg(tracks, state) {
  if (state?.version !== 1) return;
  const byPath = new Map(tracks.map(track => [track.path, track]));
  const events = new Map(), competitions = new Map();
  for (const track of tracks) for (const result of track.demozoo?.competitions ?? []) {
    const party = partyKey(result.party), key = identity(result);
    events.set(party, events.has(party) && events.get(party) !== result.party_id ? null : result.party_id);
    competitions.set(key, competitions.has(key) && competitions.get(key)?.id !== result.id ? null : result);
  }

  for (const [source, entry] of Object.entries(state.sources ?? {})) {
    const url = sceneOrgURL(source);
    if (!url || !Array.isArray(entry?.entries)) continue;
    for (const record of entry.entries) {
      const track = byPath.get(record?.path);
      if (!track || track.size !== record.size) continue;
      const archive = sceneOrgURL(record.archive);
      if (!archive) continue;
      const data = track.sceneorg ??= {dates:[], results:[], needsCuration:false};
      for (const value of Array.isArray(record.dates) ? record.dates : []) {
        if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) data.dates.push({value,url,archive});
      }
      const result = record.result;
      if (!result || ![result.id,result.party_id,result.position].every(Number.isSafeInteger) ||
          result.id < 1 || result.party_id < 1 || result.position < 1 ||
          !['party','name','ranking','score','event_date'].every(field => typeof result[field] === 'string')) continue;
      const known = competitions.get(identity(result)), knownParty = events.get(partyKey(result.party));
      data.results.push({...result, id:known?.id ?? result.id, party_id:knownParty ?? result.party_id, url, archive});
    }
  }

  for (const track of tracks) {
    const data = track.sceneorg;
    if (!data) continue;
    const demo = track.demozoo;
    const demoResults = demo?.competitions ?? [];
    const dates = [...new Set(data.dates.map(source => source.value))];
    data.needsCuration = dates.length > 1 || dates.some(value => dateConflict(demo?.date,value));
    track.releaseDate = demo?.date || (dates.length === 1 ? dates[0] : '');
    const effective = new Map(demoResults.map(result => [result.id,result]));
    const grouped = new Map();
    for (const result of data.results) {
      if (!grouped.has(result.id)) grouped.set(result.id, []);
      grouped.get(result.id).push(result);
    }
    for (const [id, results] of grouped) {
      const original = effective.get(id);
      const reported = original ? [original,...results] : results;
      const ranks = new Set(reported.map(result=>ranking(result.ranking)).filter(Boolean));
      const points = new Set(reported.map(result=>score(result.score)).filter(Boolean));
      const dateDisagreement = reported.some(a=>reported.some(b=>dateConflict(a.event_date,b.event_date)));
      const conflict = ranks.size>1 || points.size>1 || dateDisagreement;
      data.needsCuration ||= conflict || (!original && demoResults.length>0);
      if (original) {
        if (!original.ranking && !conflict) {
          effective.set(id, {...original, ranking:results[0].ranking, position:results[0].position});
        }
      } else {
        const result = results[0];
        effective.set(id, conflict ? {...result, ranking:'', position:null} : result);
      }
    }
    track.competitionResults = [...effective.values()];
  }
}

export function releaseDate(track) {
  return track?.releaseDate || track?.demozoo?.date || '';
}

export function competitionResults(track) {
  return track?.competitionResults ?? track?.demozoo?.competitions ?? [];
}
