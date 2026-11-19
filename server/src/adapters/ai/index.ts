import { z } from 'zod';

/**
 * Vendor-agnostic normalized AI security event.
 * Every vendor adapter converts its native payload into this shape, so the core system
 * never depends on a specific vendor's format (Adapter pattern).
 */
export interface NormalizedAiEvent {
  externalEventId: string;
  deviceCode: string;
  eventType: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  occurredAt: Date;
  description?: string;
  evidenceUrl?: string;
  raw: unknown;
}

export interface AiAdapter {
  readonly name: string;
  normalize(payload: unknown): NormalizedAiEvent[];
}

const iso = z.string().datetime({ offset: true });
const httpsUrl = z
  .string()
  .url()
  .refine((u) => u.startsWith('https://'), 'evidence url must be https')
  .optional();

// ---------------- generic (canonical RSC format) ----------------
const genericEvent = z.object({
  event_id: z.string().min(1).max(120),
  device_code: z.string().min(1).max(80),
  event_type: z.string().min(1).max(60),
  severity: z.enum(['low', 'medium', 'high', 'critical']),
  occurred_at: iso,
  description: z.string().max(2000).optional(),
  evidence_url: httpsUrl,
});
export const genericAdapter: AiAdapter = {
  name: 'generic',
  normalize(payload) {
    const list = z.union([genericEvent, z.object({ events: z.array(genericEvent).min(1).max(100) })]).parse(payload);
    const events = 'events' in list ? list.events : [list];
    return events.map((e) => ({
      externalEventId: e.event_id,
      deviceCode: e.device_code,
      eventType: e.event_type,
      severity: e.severity,
      occurredAt: new Date(e.occurred_at),
      description: e.description,
      evidenceUrl: e.evidence_url,
      raw: e,
    }));
  },
};

// ---------------- AI CCTV style (alarm level 1-4) ----------------
const cctvEvent = z.object({
  alarmId: z.union([z.string(), z.number()]).transform(String),
  cameraId: z.string().min(1).max(80),
  alarmType: z.enum(['intrusion', 'loitering', 'line_crossing', 'face_blacklist', 'crowd', 'abandoned_object', 'tamper', 'other']),
  level: z.number().int().min(1).max(4),
  time: iso,
  snapshotUrl: httpsUrl,
  zone: z.string().max(200).optional(),
});
const LEVEL: Record<number, NormalizedAiEvent['severity']> = { 1: 'low', 2: 'medium', 3: 'high', 4: 'critical' };
export const cctvAdapter: AiAdapter = {
  name: 'cctv_ai',
  normalize(payload) {
    const e = cctvEvent.parse(payload);
    return [
      {
        externalEventId: e.alarmId,
        deviceCode: e.cameraId,
        eventType: `cctv.${e.alarmType}`,
        severity: LEVEL[e.level],
        occurredAt: new Date(e.time),
        description: e.zone ? `โซน ${e.zone}` : undefined,
        evidenceUrl: e.snapshotUrl,
        raw: e,
      },
    ];
  },
};

// ---------------- LPR (license plate recognition) ----------------
const lprEvent = z.object({
  id: z.string().min(1).max(120),
  camera: z.string().min(1).max(80),
  plate: z.string().min(1).max(20),
  province: z.string().max(60).optional(),
  list: z.enum(['whitelist', 'blacklist', 'unknown']).default('unknown'),
  ts: iso,
  image: httpsUrl,
});
export const lprAdapter: AiAdapter = {
  name: 'lpr',
  normalize(payload) {
    const e = lprEvent.parse(payload);
    return [
      {
        externalEventId: e.id,
        deviceCode: e.camera,
        eventType: `lpr.${e.list}`,
        severity: e.list === 'blacklist' ? 'high' : 'low',
        occurredAt: new Date(e.ts),
        description: `ทะเบียน ${e.plate}${e.province ? ` ${e.province}` : ''}`,
        evidenceUrl: e.image,
        raw: e,
      },
    ];
  },
};

// ---------------- Panic button ----------------
const panicEvent = z.object({ eventId: z.string().min(1).max(120), deviceId: z.string().min(1).max(80), pressedAt: iso, battery: z.number().optional() });
export const panicAdapter: AiAdapter = {
  name: 'panic',
  normalize(payload) {
    const e = panicEvent.parse(payload);
    return [{ externalEventId: e.eventId, deviceCode: e.deviceId, eventType: 'panic.pressed', severity: 'critical', occurredAt: new Date(e.pressedAt), description: 'กดปุ่มฉุกเฉิน', raw: e }];
  },
};

// ---------------- AI Fire detection ----------------
const fireEvent = z.object({
  uid: z.string().min(1).max(120),
  sensor: z.string().min(1).max(80),
  kind: z.enum(['smoke', 'flame', 'heat']),
  confidence: z.number().min(0).max(1),
  at: iso,
  frame: httpsUrl,
});
export const fireAdapter: AiAdapter = {
  name: 'fire',
  normalize(payload) {
    const e = fireEvent.parse(payload);
    return [
      {
        externalEventId: e.uid,
        deviceCode: e.sensor,
        eventType: `fire.${e.kind}`,
        severity: e.confidence >= 0.8 ? 'critical' : e.confidence >= 0.5 ? 'high' : 'medium',
        occurredAt: new Date(e.at),
        description: `ตรวจพบ ${e.kind} ความมั่นใจ ${Math.round(e.confidence * 100)}%`,
        evidenceUrl: e.frame,
        raw: e,
      },
    ];
  },
};

export const adapters: Record<string, AiAdapter> = {
  generic: genericAdapter,
  cctv_ai: cctvAdapter,
  lpr: lprAdapter,
  panic: panicAdapter,
  fire: fireAdapter,
};

export function getAdapter(name: string): AiAdapter {
  const a = adapters[name];
  if (!a) throw new Error(`unknown adapter ${name}`);
  return a;
}

/** Map AI event types to incident categories when auto-creating incidents. */
export function incidentCategoryFor(eventType: string): string {
  if (eventType.startsWith('fire.')) return 'fire';
  if (eventType.startsWith('panic.')) return 'medical';
  if (eventType.includes('intrusion') || eventType.includes('line_crossing')) return 'intrusion';
  if (eventType.includes('tamper')) return 'vandalism';
  if (eventType.startsWith('lpr.')) return 'suspicious';
  return 'alarm';
}
