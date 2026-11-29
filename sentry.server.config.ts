import * as Sentry from "@sentry/nextjs";
import { sentryDataCollection } from "./sentry.data-collection";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.VERCEL_ENV ?? "development",
    release: process.env.VERCEL_GIT_COMMIT_SHA,
    tracesSampleRate: 0.2,
    dataCollection: sentryDataCollection,
  });
}
