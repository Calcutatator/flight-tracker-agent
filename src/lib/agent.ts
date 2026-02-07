import { z } from "zod";
import { createAgentApp } from "@lucid-agents/hono";
import { createAgent } from "@lucid-agents/core";
import { http } from "@lucid-agents/http";
import { payments, paymentsFromEnv } from "@lucid-agents/payments";

const agent = await createAgent({
  name: "flight-tracker-agent",
  version: "1.0.0",
  description: "Real-time global flight tracking via OpenSky Network. Live aircraft positions, speeds, and altitudes.",
})
  .use(http())
  .use(payments({ config: paymentsFromEnv() }))
  .build();

const { app, addEntrypoint } = await createAgentApp(agent);

const SKY = "https://opensky-network.org/api";

function formatState(s: any[]) {
  return {
    icao24: s[0],
    callsign: s[1]?.trim() || null,
    originCountry: s[2],
    longitude: s[5],
    latitude: s[6],
    altitudeM: s[7] ? +s[7].toFixed(0) : null,
    onGround: s[8],
    velocityMs: s[9] ? +s[9].toFixed(1) : null,
    heading: s[10] ? +s[10].toFixed(1) : null,
    verticalRateMs: s[11] ? +s[11].toFixed(1) : null,
  };
}

// 1. FREE: Overview - aircraft count in a sample region (NYC area)
addEntrypoint({
  key: "overview",
  description: "Free overview of live aircraft in the New York metro area",
  input: z.object({}),
  price: "0",
  handler: async () => {
    const res = await fetch(`${SKY}/states/all?lamin=40.4&lomin=-74.5&lamax=41.0&lomax=-73.5`);
    const data = await res.json();
    const states = (data.states || []).map(formatState);
    const airborne = states.filter((s: any) => !s.onGround);
    return {
      output: {
        status: "succeeded",
        region: "New York Metro",
        time: data.time,
        totalAircraft: states.length,
        airborne: airborne.length,
        onGround: states.length - airborne.length,
        sample: airborne.slice(0, 5),
      },
    };
  },
});

// 2. PAID: Area - aircraft in a custom bounding box
addEntrypoint({
  key: "area",
  description: "All aircraft in a geographic bounding box with full details",
  input: z.object({
    latMin: z.number().min(-90).max(90),
    lonMin: z.number().min(-180).max(180),
    latMax: z.number().min(-90).max(90),
    lonMax: z.number().min(-180).max(180),
  }),
  price: "0.001",
  handler: async (ctx) => {
    const input = ctx.input as { latMin: number; lonMin: number; latMax: number; lonMax: number };
    const res = await fetch(
      `${SKY}/states/all?lamin=${input.latMin}&lomin=${input.lonMin}&lamax=${input.latMax}&lomax=${input.lonMax}`
    );
    const data = await res.json();
    const states = (data.states || []).map(formatState);
    const airborne = states.filter((s: any) => !s.onGround);
    return {
      output: {
        status: "succeeded",
        time: data.time,
        totalAircraft: states.length,
        airborne: airborne.length,
        aircraft: airborne.sort((a: any, b: any) => (b.altitudeM || 0) - (a.altitudeM || 0)),
      },
    };
  },
});

// 3. PAID: Track - track a specific aircraft by callsign
addEntrypoint({
  key: "track",
  description: "Track a specific aircraft by ICAO24 hex address",
  input: z.object({
    icao24: z.string().min(1),
  }),
  price: "0.002",
  handler: async (ctx) => {
    const input = ctx.input as { icao24: string };
    const res = await fetch(`${SKY}/states/all?icao24=${input.icao24.toLowerCase()}`);
    const data = await res.json();
    if (!data.states || data.states.length === 0) {
      return {
        output: {
          status: "succeeded",
          error: `Aircraft ${input.icao24} not currently tracked. It may be on the ground or out of coverage.`,
        },
      };
    }
    return {
      output: {
        status: "succeeded",
        time: data.time,
        aircraft: formatState(data.states[0]),
      },
    };
  },
});

// 4. PAID: Regions - compare air traffic across major regions
addEntrypoint({
  key: "regions",
  description: "Compare live air traffic across major world regions",
  input: z.object({}),
  price: "0.003",
  handler: async () => {
    const regions = [
      { name: "US East Coast", lamin: 35, lomin: -82, lamax: 42, lomax: -70 },
      { name: "US West Coast", lamin: 32, lomin: -125, lamax: 49, lomax: -115 },
      { name: "Western Europe", lamin: 43, lomin: -5, lamax: 55, lomax: 15 },
      { name: "East Asia", lamin: 30, lomin: 120, lamax: 45, lomax: 145 },
    ];
    const results = await Promise.all(
      regions.map(async (r) => {
        const res = await fetch(
          `${SKY}/states/all?lamin=${r.lamin}&lomin=${r.lomin}&lamax=${r.lamax}&lomax=${r.lomax}`
        );
        const data = await res.json();
        const states = data.states || [];
        const airborne = states.filter((s: any[]) => !s[8]);
        return {
          region: r.name,
          total: states.length,
          airborne: airborne.length,
        };
      })
    );
    return {
      output: {
        status: "succeeded",
        regions: results.sort((a, b) => b.airborne - a.airborne),
      },
    };
  },
});

// 5. PAID: Country - aircraft by origin country
addEntrypoint({
  key: "country",
  description: "Count and list aircraft from a specific origin country currently airborne",
  input: z.object({
    latMin: z.number().min(-90).max(90).default(25),
    lonMin: z.number().min(-180).max(180).default(-130),
    latMax: z.number().min(-90).max(90).default(50),
    lonMax: z.number().min(-180).max(180).default(-65),
    country: z.string().min(1).default("United States"),
  }),
  price: "0.002",
  handler: async (ctx) => {
    const input = ctx.input as { latMin: number; lonMin: number; latMax: number; lonMax: number; country: string };
    const res = await fetch(
      `${SKY}/states/all?lamin=${input.latMin}&lomin=${input.lonMin}&lamax=${input.latMax}&lomax=${input.lonMax}`
    );
    const data = await res.json();
    const states = (data.states || []).map(formatState);
    const filtered = states.filter(
      (s: any) => s.originCountry?.toLowerCase() === input.country.toLowerCase() && !s.onGround
    );
    return {
      output: {
        status: "succeeded",
        country: input.country,
        count: filtered.length,
        totalInRegion: states.length,
        aircraft: filtered.slice(0, 25),
      },
    };
  },
});

// 6. PAID: Report - comprehensive air traffic report
addEntrypoint({
  key: "report",
  description: "Comprehensive global air traffic report with regional breakdown and statistics",
  input: z.object({}),
  price: "0.005",
  handler: async () => {
    const regions = [
      { name: "US East", lamin: 35, lomin: -82, lamax: 42, lomax: -70 },
      { name: "US West", lamin: 32, lomin: -125, lamax: 49, lomax: -115 },
      { name: "Europe", lamin: 43, lomin: -5, lamax: 55, lomax: 15 },
      { name: "East Asia", lamin: 30, lomin: 120, lamax: 45, lomax: 145 },
    ];
    const results = await Promise.all(
      regions.map(async (r) => {
        const res = await fetch(
          `${SKY}/states/all?lamin=${r.lamin}&lomin=${r.lomin}&lamax=${r.lamax}&lomax=${r.lomax}`
        );
        const data = await res.json();
        const states = (data.states || []).map(formatState);
        const airborne = states.filter((s: any) => !s.onGround);
        const countries: Record<string, number> = {};
        airborne.forEach((s: any) => {
          countries[s.originCountry] = (countries[s.originCountry] || 0) + 1;
        });
        const topCountries = Object.entries(countries)
          .sort(([, a], [, b]) => b - a)
          .slice(0, 5)
          .map(([country, count]) => ({ country, count }));
        return {
          region: r.name,
          total: states.length,
          airborne: airborne.length,
          topCountries,
          highestAltitude: airborne.length
            ? Math.max(...airborne.map((s: any) => s.altitudeM || 0))
            : 0,
        };
      })
    );
    const totalAirborne = results.reduce((s, r) => s + r.airborne, 0);
    return {
      output: {
        status: "succeeded",
        totalTracked: totalAirborne,
        regions: results.sort((a, b) => b.airborne - a.airborne),
      },
    };
  },
});

export { app };
