import { assert, assertEquals } from "jsr:@std/assert";
import { dentroDaJanela, modeloDoAviso, suportaGrupo, textoParaVariavel } from "./aviso-interno.ts";

const AGORA = new Date("2026-12-02T15:00:00Z");

Deno.test("janela: dentro de 24 h menos a folga de 15 min", () => {
  assert(dentroDaJanela("2026-12-02T14:00:00Z", AGORA));
  assert(dentroDaJanela("2026-12-01T15:20:00Z", AGORA)); // 23h40
  assert(!dentroDaJanela("2026-12-01T15:10:00Z", AGORA)); // 23h50: ja na folga
  assert(!dentroDaJanela("2026-11-30T15:00:00Z", AGORA));
  assert(!dentroDaJanela(null, AGORA));
  assert(!dentroDaJanela("lixo", AGORA));
});

Deno.test("variavel do modelo: sem quebra de linha, tab nem espacos seguidos; ate 1000", () => {
  assertEquals(textoParaVariavel("Bom dia!\n\n*Pendencias*\n\tMaria   (final 1234)"), "Bom dia! | *Pendencias* | Maria (final 1234)");
  const longo = textoParaVariavel("a".repeat(2000));
  assertEquals(longo.length, 1000);
  assert(longo.endsWith("..."));
});

Deno.test("modelo do aviso: Gupshup por id, Meta por nome, Z-API nunca", () => {
  const gs = { provedor: "gupshup" as const, app: "a", origem: "5511999990000", apiKey: "k" };
  const meta = { provedor: "meta" as const, phoneId: "p", token: "t" };
  const z = { provedor: "zapi" as const, instancia: "i", token: "t", clientToken: "c" };
  assertEquals(modeloDoAviso(gs, "uuid-1", "Oi\nTime"), { id: "uuid-1", params: ["Oi | Time"] });
  assertEquals(modeloDoAviso(meta, "aviso_interno", "Oi"), {
    name: "aviso_interno", language: "pt_BR", components: [{ type: "body", parameters: [{ type: "text", text: "Oi" }] }],
  });
  assertEquals(modeloDoAviso(z, "x", "Oi"), null);
  assertEquals(modeloDoAviso(gs, "  ", "Oi"), null);
});

Deno.test("grupo so na Z-API", () => {
  assert(suportaGrupo({ provedor: "zapi", instancia: "i", token: "t", clientToken: "c" }));
  assert(!suportaGrupo({ provedor: "gupshup", app: "a", origem: "1", apiKey: "k" }));
  assert(!suportaGrupo(null));
});
