import { authorizeGet, authorizePost } from "@/lib/mcp-oauth";
export const dynamic = "force-dynamic";
export const GET = authorizeGet;
export const POST = authorizePost;
