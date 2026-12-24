import { NextRequest } from 'next/server'
import { demoSignIn } from '@/lib/demo-signin'

/**
 * The demo door: see lib/demo-signin.ts. Off unless DEMO_ENABLED=1. Only a
 * same-origin POST signs a visitor in; every other method is answered 405
 * by the door itself.
 */
const door = (request: NextRequest) => demoSignIn(request)

export const POST = door
export const GET = door
export const HEAD = door
export const PUT = door
export const PATCH = door
export const DELETE = door
export const OPTIONS = door
