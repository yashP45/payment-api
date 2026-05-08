import type { Prisma, PrismaClient } from '@prisma/client';
import type { PaymentAttemptRecord } from '../types/payment.types';

type AttemptClient = Pick<PrismaClient, 'paymentAttempt'>;
type Tx = Prisma.TransactionClient | AttemptClient;

export interface CreateAttemptInput {
  paymentId: string;
  attemptNo: number;
  status: 'SUCCESS' | 'FAILED' | 'TIMEOUT';
  response?: unknown;
  latencyMs?: number;
}

export async function createAttempt(
  prisma: Tx,
  input: CreateAttemptInput,
): Promise<PaymentAttemptRecord> {
  const created = await prisma.paymentAttempt.create({
    data: {
      paymentId: input.paymentId,
      attemptNo: input.attemptNo,
      status: input.status,
      response: (input.response ?? undefined) as Prisma.InputJsonValue | undefined,
      latencyMs: input.latencyMs,
    },
  });
  return created as PaymentAttemptRecord;
}

export async function listAttemptsByPayment(
  prisma: AttemptClient,
  paymentId: string,
): Promise<PaymentAttemptRecord[]> {
  const rows = await prisma.paymentAttempt.findMany({
    where: { paymentId },
    orderBy: { attemptNo: 'asc' },
  });
  return rows as PaymentAttemptRecord[];
}
