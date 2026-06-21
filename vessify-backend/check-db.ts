import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function check() {
  console.log("--- Checking DB state ---");
  const users = await prisma.user.findMany();
  console.log("Users:", JSON.stringify(users, null, 2));

  const orgs = await prisma.organization.findMany();
  console.log("Organizations:", JSON.stringify(orgs, null, 2));

  const members = await prisma.member.findMany();
  console.log("Members:", JSON.stringify(members, null, 2));

  const sessions = await prisma.session.findMany();
  console.log("Sessions:", JSON.stringify(sessions, null, 2));

  console.log("--- Finished DB state ---");
}

check()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
