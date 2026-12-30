import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  const email = 'demo@mobilebank.dev';
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.log(`Seed user already exists: ${email}`);
    return;
  }
  await prisma.user.create({
    data: {
      email,
      displayName: 'Demo User',
      passwordHash: await bcrypt.hash('Demo1234', 10),
      accounts: {
        create: {
          number: '1000000001',
          balanceCents: 125_000,
          transactions: {
            create: [{ type: 'DEPOSIT', amountCents: 125_000, balanceAfterCents: 125_000, description: 'Opening deposit' }],
          },
        },
      },
    },
  });
  console.log(`Seeded ${email} / Demo1234`);
}

main().finally(() => prisma.$disconnect());
