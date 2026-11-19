import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';

export class AppError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (msg: string, details?: unknown) => new AppError(400, 'BAD_REQUEST', msg, details);
export const unauthorized = (msg = 'กรุณาเข้าสู่ระบบ') => new AppError(401, 'UNAUTHORIZED', msg);
export const forbidden = (msg = 'คุณไม่มีสิทธิ์ดำเนินการนี้') => new AppError(403, 'FORBIDDEN', msg);
export const notFound = (msg = 'ไม่พบข้อมูล') => new AppError(404, 'NOT_FOUND', msg);
export const conflict = (msg: string, details?: unknown) => new AppError(409, 'CONFLICT', msg, details);
export const unprocessable = (msg: string, details?: unknown) => new AppError(422, 'BUSINESS_RULE', msg, details);

type ZIssue = ZodError['issues'][number];

/** zod default (English) messages are replaced by Thai; custom messages from schemas are kept. */
const isDefaultMsg = (m?: string) => !m || /^(Invalid|Too (small|big)|Expected|Required|Unrecognized)/.test(m);

const zodMessageTh = (issue: ZIssue): string => {
  if (!isDefaultMsg(issue.message)) return issue.message;
  const i = issue as ZIssue & { origin?: string; minimum?: number | bigint; maximum?: number | bigint; format?: string; errors?: ZIssue[][] };
  switch (issue.code) {
    case 'invalid_type':
      return /received (undefined|null)/.test(issue.message ?? '') ? 'จำเป็นต้องระบุ' : 'รูปแบบข้อมูลไม่ถูกต้อง';
    case 'too_small':
      if (i.origin === 'string') return `ต้องมีอย่างน้อย ${i.minimum} ตัวอักษร`;
      if (i.origin === 'array') return `ต้องมีอย่างน้อย ${i.minimum} รายการ`;
      return `ต้องไม่น้อยกว่า ${i.minimum}`;
    case 'too_big':
      if (i.origin === 'string') return `ต้องไม่เกิน ${i.maximum} ตัวอักษร`;
      if (i.origin === 'array') return `ต้องไม่เกิน ${i.maximum} รายการ`;
      return `ต้องไม่เกิน ${i.maximum}`;
    case 'invalid_value':
      return 'ค่าที่เลือกไม่ถูกต้อง';
    case 'invalid_format':
      if (i.format === 'email') return 'อีเมลไม่ถูกต้อง';
      if (i.format === 'uuid' || i.format === 'guid') return 'รหัสอ้างอิงไม่ถูกต้อง';
      if (i.format === 'datetime' || i.format === 'date') return 'วันที่/เวลาไม่ถูกต้อง';
      return 'รูปแบบไม่ถูกต้อง';
    case 'unrecognized_keys':
      return 'มีฟิลด์ที่ไม่รู้จัก';
    case 'invalid_union': {
      // Prefer the most specific branch error (e.g. checksum / regex message) over generic type mismatch
      const branchIssues = (i.errors ?? []).flat();
      const specific = branchIssues.find((b) => b.code !== 'invalid_type' && b.code !== 'invalid_value') ?? branchIssues.find((b) => b.code !== 'invalid_value');
      return specific ? zodMessageTh(specific) : 'ข้อมูลไม่ถูกต้อง';
    }
    default:
      return 'ข้อมูลไม่ถูกต้อง';
  }
};

export function zodToFieldErrors(err: ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of err.issues) {
    const key = issue.path.join('.') || '_';
    if (!out[key]) out[key] = zodMessageTh(issue);
  }
  return out;
}

interface PgError {
  code?: string;
  constraint?: string;
  detail?: string;
  message: string;
}

const constraintMessages: Record<string, string> = {
  schedules_no_overlap: 'ตารางเวรซ้อนกับเวรเดิมของพนักงานคนนี้',
  payroll_items_no_double_regular: 'พนักงานอยู่ใน Payroll ปกติของงวดที่ทับซ้อนอยู่แล้ว',
  invoices_doc_no_uq: 'เลขที่เอกสารซ้ำ',
  employees_code_uq: 'รหัสพนักงานซ้ำ',
  employees_national_id_uq: 'เลขบัตรประชาชนนี้มีอยู่ในระบบแล้ว',
  users_email_uq: 'อีเมลนี้ถูกใช้แล้ว',
  clients_code_uq: 'รหัสลูกค้าซ้ำ',
  sites_code_uq: 'รหัสหน่วยงานซ้ำ',
  equipment_assignments_open_uq: 'อุปกรณ์นี้ถูกเบิกจ่ายอยู่แล้ว ต้องรับคืนก่อน',
  attendance_schedule_uq: 'เวรนี้มีการลงเวลาแล้ว',
  attendance_periods_no_overlap: 'งวดเวลาทับซ้อนกับงวดเดิม',
  daily_reports_site_date_shift_uq: 'มีรายงานประจำวันของหน่วยงาน/วันที่/ผลัดนี้แล้ว',
  payroll_items_payroll_run_id_employee_id_key: 'พนักงานซ้ำในรอบเงินเดือนเดียวกัน',
  shift_swap_pending_uq: 'มีคำขอสลับเวรที่รออนุมัติอยู่แล้ว',
  payroll_runs_one_reversal_uq: 'รอบเงินเดือนนี้ถูก Reverse แล้ว',
  users_employee_uq: 'พนักงานนี้มีบัญชีผู้ใช้อยู่แล้ว',
};

export function mapPgError(err: PgError): AppError | null {
  if (!err || typeof err.code !== 'string') return null;
  const c = err.constraint ?? '';
  switch (err.code) {
    case '23505':
      return conflict(constraintMessages[c] ?? 'ข้อมูลซ้ำกับที่มีอยู่แล้ว', { constraint: c });
    case '23P01':
      return conflict(constraintMessages[c] ?? 'ข้อมูลทับซ้อนกับที่มีอยู่แล้ว', { constraint: c });
    case '23503':
      return conflict(
        err.message.includes('update or delete')
          ? 'ไม่สามารถลบได้ เนื่องจากมีข้อมูลอื่นอ้างอิงอยู่'
          : 'ข้อมูลอ้างอิงไม่ถูกต้อง (ไม่พบรายการที่อ้างถึง)',
        { constraint: c },
      );
    case '23514':
      return unprocessable(constraintMessages[c] ?? 'ข้อมูลไม่ผ่านเงื่อนไขของระบบ', { constraint: c });
    case '23502':
      return badRequest('ข้อมูลที่จำเป็นไม่ครบถ้วน');
    case '22P02':
    case '22007':
    case '22008':
      return badRequest('รูปแบบข้อมูลไม่ถูกต้อง');
    case 'P0001':
      return unprocessable(err.message);
    default:
      return null;
  }
}

export function errorHandler(error: FastifyError | Error, req: FastifyRequest, reply: FastifyReply) {
  if (error instanceof AppError) {
    return reply.status(error.statusCode).send({ error: { code: error.code, message: error.message, details: error.details } });
  }
  if (error instanceof ZodError) {
    return reply
      .status(400)
      .send({ error: { code: 'VALIDATION', message: 'ข้อมูลไม่ถูกต้อง กรุณาตรวจสอบ', fields: zodToFieldErrors(error) } });
  }
  const pgErr = error as unknown as PgError;
  const mapped = mapPgError(pgErr);
  if (mapped) {
    req.log.warn({ pgCode: pgErr.code, constraint: pgErr.constraint }, 'db constraint');
    return reply.status(mapped.statusCode).send({ error: { code: mapped.code, message: mapped.message, details: mapped.details } });
  }
  const fe = error as FastifyError;
  if (fe.statusCode && fe.statusCode < 500) {
    const msg =
      fe.statusCode === 429
        ? 'มีการเรียกใช้งานบ่อยเกินไป กรุณารอสักครู่'
        : fe.statusCode === 413
          ? 'ไฟล์หรือข้อมูลมีขนาดใหญ่เกินกำหนด'
          : fe.statusCode === 415
            ? 'ชนิดข้อมูลไม่รองรับ'
            : 'คำขอไม่ถูกต้อง';
    return reply.status(fe.statusCode).send({ error: { code: fe.code ?? 'HTTP_ERROR', message: msg } });
  }
  req.log.error({ err: { message: error.message, stack: error.stack } }, 'unhandled error');
  return reply
    .status(500)
    .send({ error: { code: 'INTERNAL', message: 'เกิดข้อผิดพลาดภายในระบบ กรุณาลองใหม่หรือติดต่อผู้ดูแล', requestId: req.id } });
}
