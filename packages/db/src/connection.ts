import mongoose from 'mongoose';

let isConnected = false;

/**
 * Connect to MongoDB. Reuses existing connection if already connected.
 */
export async function connectDB(uri: string): Promise<void> {
  if (isConnected) return;

  try {
    await mongoose.connect(uri, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
    });
    isConnected = true;
    console.log('✅ Connected to MongoDB');
  } catch (error) {
    // Throw, don't process.exit: callers (API/worker bootstrap, tests)
    // decide how to handle a failed connection.
    isConnected = false;
    throw error;
  }
}

/**
 * Check if MongoDB is connected.
 */
export function isDBConnected(): boolean {
  return mongoose.connection.readyState === 1;
}

/**
 * Disconnect from MongoDB.
 */
export async function disconnectDB(): Promise<void> {
  if (!isConnected && mongoose.connection.readyState === 0) return;
  await mongoose.disconnect();
  isConnected = false;
  console.log('📦 Disconnected from MongoDB');
}
