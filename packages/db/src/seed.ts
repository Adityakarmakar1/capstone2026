import dotenv from 'dotenv';
import { connectDB, disconnectDB } from './connection.js';
import { User } from './models.js';

dotenv.config({ path: '../../.env' });

async function seed() {
  const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/siteiq';
  await connectDB(uri);

  const email = process.env.DEV_USER_EMAIL || 'dev@siteiq.local';

  const existing = await User.findOne({ email });
  if (existing) {
    console.log(`✅ Dev user already exists: ${email} (${existing._id}) — register in the dashboard to adopt its data.`);
  } else {
    const user = await User.create({ email });
    console.log(`✅ Seeded dev user: ${email} (${user._id}) — first dashboard registration adopts this account.`);
  }

  await disconnectDB();
}

seed().catch((err) => {
  console.error('❌ Seed failed:', err);
  process.exit(1);
});
