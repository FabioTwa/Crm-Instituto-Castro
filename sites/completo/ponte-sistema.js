// IC · Sistema completo (IC_SITE=completo): no lugar do login real do sistema interno.
// Dados fictícios. Esconde o menu próprio (o menu é o da moldura) e liga a tela Usuários.
(function () {
  'use strict';
  var st = document.createElement('style');
  st.textContent = '#nav{display:none!important}.app{grid-template-columns:minmax(0,1fr)!important}header>img{display:none}header .tag.tg-wa{display:none}';
  document.head.appendChild(st);
  var U = { eu: 'u1', pode_totem: true, usuarios: [
    { id: 'u1', nome: 'Fábio', email: 'fabio@demo.invalid', perfil: 'Admin', ativo: true, sistema: true, recepcao: true, totem: true },
    { id: 'u2', nome: 'Instituto Castro', email: 'adm@demo.invalid', perfil: 'Admin', ativo: true, sistema: true, recepcao: true, totem: false },
    { id: 'u3', nome: 'Juliana', email: 'juliana@demo.invalid', perfil: 'Admin', ativo: true, sistema: true, recepcao: false, totem: false },
    { id: 'u4', nome: 'Ana Paula', email: 'ana@demo.invalid', perfil: 'Atendente', ativo: true, sistema: false, recepcao: true, totem: false } ] };
  window.IC_SB = {
    auth: { signOut: function () { return Promise.resolve(); } },
    rpc: function (n, a) {
      if (n === 'ic_sistema_pode_gerir') return Promise.resolve({ data: true, error: null });
      if (n === 'ic_sistema_usuarios') return Promise.resolve({ data: U, error: null });
      if (n === 'ic_sistema_definir_acesso') {
        U.usuarios.forEach(function (u) { if (u.id === a.p_user) u[a.p_area] = a.p_valor; });
        return Promise.resolve({ data: true, error: null });
      }
      return Promise.resolve({ data: null, error: { message: 'Indisponível na demonstração.' } });
    }
  };
  document.addEventListener('DOMContentLoaded', function () {
    setTimeout(function () { document.dispatchEvent(new CustomEvent('ic-sistema-entrou')); }, 100);
  });
})();
