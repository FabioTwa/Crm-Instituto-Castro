import { assertEquals } from "jsr:@std/assert@1";
import { ehMensagemAutomatica } from "./mensagem-automatica.ts";

Deno.test("codigos de sistema sao automaticos", () => {
  for (const t of [
    "76504 é seu código de confirmação do Facebook",
    "64198 é seu código de confirmação do Facebook",
    "G-123456 is your Google verification code.",
    "Seu código de verificação do Instagram é 482913",
    "Use 9381 como código de acesso. Não compartilhe com ninguém.",
    "Your WhatsApp code: 123-456. Don't share this code with others",
    "123456 is your Facebook confirmation code",
  ]) assertEquals(ehMensagemAutomatica(t), true, t);
});

Deno.test("mensagens de paciente nao sao automaticas", () => {
  for (const t of [
    "Oi, tudo bem?",
    "Meu telefone é 11 98765-4321",
    "Minha carteirinha é 123456789012",
    "Aceita convênio SulAmérica",
    "Master Ii",
    "Qual o código do procedimento? Recebi o pedido 40304361",
    "Prefiro dia 12/12 às 1530",
    "",
  ]) assertEquals(ehMensagemAutomatica(t), false, t);
});
