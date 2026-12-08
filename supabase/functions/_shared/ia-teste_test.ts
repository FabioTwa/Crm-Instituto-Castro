import { assertEquals } from "jsr:@std/assert";
import { faseTeste, numerosTeste } from "./ia-teste.ts";

Deno.test("numerosTeste normaliza, ignora lixo e duplicados", () => {
  assertEquals(numerosTeste("(11) 97806-4033; 5511978064033, abc\n1178064033"), ["5511978064033"]);
  assertEquals(numerosTeste(""), []);
  assertEquals(numerosTeste(null), []);
});

Deno.test("sem configuracao: sombra ligada e atende todos", () => {
  assertEquals(faseTeste({}, "5511978064033"), { atende: true, sombra: true, restrito: false, semIa: false });
});

Deno.test("so 'false' desliga o modo sombra", () => {
  assertEquals(faseTeste({ modo_sombra: "false" }, "5511978064033").sombra, false);
  assertEquals(faseTeste({ modo_sombra: " FALSE " }, "5511978064033").sombra, false);
  assertEquals(faseTeste({ modo_sombra: "nao" }, "5511978064033").sombra, true);
});

Deno.test("lista de teste restringe aos numeros listados", () => {
  const cfg = { numeros_teste: "11 97806-4033" };
  assertEquals(faseTeste(cfg, "+55 11 97806-4033").atende, true);
  assertEquals(faseTeste(cfg, "5511912345678").atende, false);
  assertEquals(faseTeste(cfg, "5511912345678").restrito, true);
});

Deno.test("numeros_sem_ia: a Jully nunca atende, mesmo na lista de teste", () => {
  const cfg = { numeros_sem_ia: "(31) 3668-7955", numeros_teste: "553136687955" };
  assertEquals(faseTeste(cfg, "553136687955"), { atende: false, sombra: true, restrito: true, semIa: true });
  assertEquals(faseTeste({ numeros_sem_ia: "553136687955" }, "5511912345678").atende, true);
});
