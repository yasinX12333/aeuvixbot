/**
 * Canonical D1 accessors for the aeuviXbot control plane.
 *
 * The implementation lives in `./db`; this module is the stable import path
 * used by the email triage and dispatch code so callers do not depend on the
 * accessor file's original name.
 */
export * from './db';
