import { metadata } from "@/lib/mcp-oauth";
export const dynamic = "force-dynamic";
export const GET = () => metadata("authorization");
