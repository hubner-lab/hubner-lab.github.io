import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { buildTeam, titleOf } from '../../lib/team';

// Every team entry the member-card sync did not write (no `uid`): the files still kept by hand.
// The admin tab of /members offers them for adoption into a record an admin keeps. Nothing here
// is new information: the same people and texts are on the Team page and in the public repo.
// `role` is always the title the page prints, and `alumni` says whether the position is Alumni:
// the admin tab still reads both in this shape, until its forms follow the trimmed card.
export const GET: APIRoute = async () => {
  const { pis, current, alumni } = buildTeam(await getCollection('team'));
  const list = [...pis, ...current, ...alumni]
    .filter((p) => !p.uid)
    .map((p) => ({
      slug: p.id,
      name: p.name,
      role: titleOf(p),
      group: p.group,
      alumni: p.group === 'alumni',
      bio: p.bio,
      interests: p.interests.length ? p.interests : undefined,
      email: p.email,
      orcid: p.orcid,
      scholar: p.scholar,
      github: p.github,
      yearJoined: p.yearJoined,
      order: p.order,
      hasPhoto: p.photo ? true : undefined,
    }));
  return new Response(JSON.stringify(list), {
    headers: { 'Content-Type': 'application/json' },
  });
};
