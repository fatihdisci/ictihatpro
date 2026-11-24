"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { DecisionLookupResult } from "@/lib/decision-lookup";
import { citationParts } from "../_lib/decision-citation";
import { Markdown } from "./Markdown";
import { CopyButton } from "./CopyButton";

export function DecisionLookup({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [citation, setCitation] = useState("");
  const [result, setResult] = useState<DecisionLookupResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const response = await fetch("/api/decision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ citation }),
        signal: controller.signal,
      });
      if (response.status === 401) {
        onUnauthorized();
        return;
      }
      const data = await response.json().catch(() => ({}));
      if (!data.status) throw new Error(data.error || `Karar aranamadı (HTTP ${response.status}).`);
      setResult(data);
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Karar aranamadı.");
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const found = result?.status === "found" ? result : null;
  const parts = found && citationParts(found.decision);
  const url = found && `https://mevzuat.adalet.gov.tr/ictihat/${found.decision.documentId}`;
  let message = error;
  if (result?.status === "not_found") message = "Bu künyeyle eşleşen bir Bedesten kaydı bulunamadı. Numaraları ve varsa daire ile tarihi kontrol edin.";
  if (result?.status === "ambiguous") message = "Birden fazla kayıt eşleşti. Künyeye daireyi veya karar tarihini ekleyip yeniden arayın.";
  if (result?.status === "invalid" || result?.status === "unverified") message = result.message;

  return (
    <section className="hero lookup">
      <h1>Künyeden <em>karar bul</em></h1>
      <form className="hero-composer lookup-form" onSubmit={search}>
        <div className="field">
          <label htmlFor="decision-citation">Karar künyesi</label>
          <p id="citation-example" className="composer-hint">
            Örneğin Yargıtay 12. Hukuk Dairesi, E. 2022/9482, K. 2023/3369
          </p>
          <textarea
            id="decision-citation"
            name="citation"
            aria-describedby="citation-example"
            rows={3}
            required
            maxLength={1000}
            value={citation}
            readOnly={busy}
            onChange={(event) => {
              setCitation(event.target.value);
              setResult(null);
              setError("");
            }}
          />
        </div>
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? "Karar aranıyor…" : "Kararın tam metnini getir"}
        </button>
      </form>
      <p role="status" className="lookup-status">{message || (found ? "Esas ve karar numaraları metinde doğrulandı." : "")}</p>
      {result?.status === "ambiguous" && (
        <ul>
          {result.candidates.map((candidate) => {
            const { heading, numbers } = citationParts(candidate);
            return <li key={candidate.documentId}>{heading} · {numbers}</li>;
          })}
        </ul>
      )}
      {found && parts && url && (
        <article className="source lookup-document">
          <h2>{parts.heading}</h2>
          <p className="meta">{parts.numbers}</p>
          <div className="source-actions">
            <a href={url} target="_blank" rel="noreferrer" className="act">Resmî kayıt</a>
            <CopyButton text={[parts.heading, parts.numbers, url, "", found.document.text].join("\n")}
              label="Tam metni kopyala" className="act" />
          </div>
          {found.document.mimeType.includes("html")
            ? <div className="lookup-text prose"><Markdown>{found.document.text}</Markdown></div>
            : <div className="lookup-text lookup-plain">{found.document.text}</div>}
        </article>
      )}
    </section>
  );
}
