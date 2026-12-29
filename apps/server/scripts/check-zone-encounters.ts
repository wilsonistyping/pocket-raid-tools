/**
 * Which encounters does WCL file under a raid zone? Used to verify a registry entry in
 * packages/core/src/tiers.ts before adding an id (zone 53 is missing from worldData.zones, so
 * this goes through worldData.zone(id:)). Also lists the encounters a report contains so the
 * zone answer can be cross-checked against a real log.
 *
 * Run: pnpm --filter @raid/server exec tsx scripts/check-zone-encounters.ts <zoneId> [reportCode]
 * Verification tooling, not feature code.
 */
import { wclRequest } from '../src/wcl/client.js';
import { getReportSnapshot } from '../src/services/report.js';

const zoneId = Number(process.argv[2] ?? 53);
const reportCode = process.argv[3];

const ZONE_QUERY = /* GraphQL */ `
  query ZoneEncounters($id: Int!) {
    worldData {
      zone(id: $id) {
        id
        name
        encounters { id name }
      }
    }
  }
`;

interface ZoneResp {
  worldData: { zone: { id: number; name: string; encounters: { id: number; name: string }[] } | null };
}

const zone = (await wclRequest<ZoneResp>(ZONE_QUERY, { id: zoneId })).worldData.zone;
if (!zone) {
  console.log(`zone ${zoneId}: not found`);
} else {
  console.log(`zone ${zone.id} ${zone.name}:`);
  for (const e of zone.encounters) console.log(`  ${e.id}\t${e.name}`);
}

if (reportCode) {
  const { meta } = await getReportSnapshot(reportCode);
  console.log(`\nreport ${reportCode} encounters:`);
  for (const enc of meta.encounters) {
    const kills = enc.pulls.filter((p) => p.kill).length;
    console.log(`  ${enc.encounterID}	${enc.name}	kind=${enc.kind}	pulls=${enc.pulls.length}	kills=${kills}`);
  }
}
