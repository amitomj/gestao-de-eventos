import React from 'react';
import { 
  BookOpen, 
  Users, 
  Settings, 
  Calendar, 
  CheckCircle2, 
  FileText, 
  Download, 
  Plus, 
  History, 
  UserCircle,
  ExternalLink,
  Info
} from 'lucide-react';

export const UserManualContent: React.FC = () => (
  <div className="space-y-12 text-sm font-sans max-w-5xl mx-auto pb-20">
    <section className="space-y-4">
      <div className="flex items-center gap-3 border-b-2 border-brand-dark pb-2">
        <Info className="text-brand-accent" size={24} />
        <h2 className="text-2xl font-serif italic text-brand-dark">1. Introdução</h2>
      </div>
      <p className="text-brand-text-soft leading-relaxed italic">
        Bem-vindo à Plataforma de Gestão de Eventos e Formação. Este sistema foi concebido para simplificar o processo de inscrição, 
        acompanhamento e certificação de ações de formação. O manual abaixo descreve detalhadamente as funcionalidades para utilizadores regulares e administradores.
      </p>
    </section>

    {/* --- PORTAL DO UTILIZADOR --- */}
    <section className="space-y-6 bg-brand-bg/30 p-8 border border-brand-border">
      <div className="flex items-center gap-3 border-b border-brand-border pb-2">
        <Users className="text-brand-accent" size={20} />
        <h2 className="text-xl font-serif italic text-brand-dark uppercase tracking-widest text-[14px]">2. Portal do Utilizador</h2>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-10 items-start">
        <div className="space-y-6">
          <div className="space-y-2">
            <h3 className="font-bold text-brand-dark flex items-center gap-2">
              <UserCircle size={16} className="text-brand-accent" /> 2.1 Gestão de Perfil
            </h3>
            <p className="text-xs text-brand-text-soft">
              Ao entrar pela primeira vez, deve completar o seu perfil (Nome, Cargo e Tribunal). 
              Pode editar estes dados a qualquer momento clicando em <strong>"Editar Perfil"</strong> no cabeçalho.
            </p>
          </div>

          <div className="space-y-2">
            <h3 className="font-bold text-brand-dark flex items-center gap-2">
              <Calendar size={16} className="text-brand-accent" /> 2.2 Inscrição em Eventos
            </h3>
            <p className="text-xs text-brand-text-soft">
              No portal principal, verá os <strong>"Ciclos de Eventos Disponíveis"</strong>. Cada evento pode ter múltiplas sessões (datas).
            </p>
            <ul className="list-disc pl-5 text-[11px] space-y-1 text-brand-text-soft">
              <li><strong>Sessão Única:</strong> Escolha uma das datas disponíveis.</li>
              <li><strong>Múltiplas Sessões:</strong> Permite inscrever-se em várias datas do mesmo ciclo.</li>
              <li><strong>Inscrição em Massa:</strong> Se o evento permitir, pode inscrever-se em todas as datas de uma vez.</li>
            </ul>
          </div>

          <div className="space-y-2">
            <h3 className="font-bold text-brand-dark flex items-center gap-2">
              <CheckCircle2 size={16} className="text-brand-accent" /> 2.3 Confirmação de Presença
            </h3>
            <p className="text-xs text-brand-text-soft">
              No dia da formação, ao aceder ao portal, surgirá um aviso para <strong>"Confirmar Presença"</strong>. Esta ação é crucial para o registo institucional.
            </p>
          </div>
        </div>

        <div className="space-y-4">
          <img 
            src="/src/assets/images/user_portal_manual_1779143218779.png" 
            alt="Interface do Utilizador" 
            className="w-full border border-brand-border shadow-lg grayscale-20 hover:grayscale-0 transition-all cursor-zoom-in" 
          />
          <p className="text-[10px] italic text-brand-text-soft text-center">Exemplo: Visualização de Ciclos de Eventos e Sessões no Portal do Utilizador.</p>
        </div>
      </div>

      <div className="space-y-4 pt-4">
        <h3 className="font-bold text-brand-dark flex items-center gap-2">
          <History size={16} className="text-brand-accent" /> 2.4 Histórico e Exportação
        </h3>
        <p className="text-xs text-brand-text-soft">
          Aceda a <strong>"Minhas Participações"</strong> no menu lateral para ver o seu histórico completo. 
          Pode exportar um relatório em Excel clicando em <strong>"Exportar Participações"</strong>, selecionando o intervalo de datas pretendido.
        </p>
      </div>
    </section>

    {/* --- ADMINISTRAÇÃO --- */}
    <section className="space-y-6 p-8 border border-brand-dark/10 shadow-sm relative overflow-hidden">
      <div className="absolute top-0 right-0 p-4 opacity-5">
        <Settings size={120} />
      </div>
      
      <div className="flex items-center gap-3 border-b border-brand-border pb-2 relative z-10">
        <Settings className="text-brand-dark" size={20} />
        <h2 className="text-xl font-serif italic text-brand-dark uppercase tracking-widest text-[14px]">3. Área de Administração</h2>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-10 items-start relative z-10">
        <div className="space-y-4 order-2 md:order-1">
          <img 
            src="/src/assets/images/admin_dashboard_manual_1779143201392.png" 
            alt="Dashboard Administrativo" 
            className="w-full border border-brand-border shadow-xl hover:shadow-2xl transition-shadow" 
          />
          <p className="text-[10px] italic text-brand-text-soft text-center">Exemplo: Painel de Gestão de Eventos com ferramentas de edição e controlo.</p>
        </div>

        <div className="space-y-6 order-1 md:order-2">
          <div className="space-y-2">
            <h3 className="font-bold text-brand-dark flex items-center gap-2">
              <Plus size={16} className="text-brand-dark" /> 3.1 Criação de Eventos
            </h3>
            <p className="text-xs text-brand-text-soft">
              Clique em <strong>"Criar Novo Evento"</strong>. Defina o nome, descrição, tipo de inscrição e se deseja arquivamento automático.
            </p>
          </div>

          <div className="space-y-2">
            <h3 className="font-bold text-brand-dark flex items-center gap-2">
              <FileText size={16} className="text-brand-dark" /> 3.2 Gestão de Documentos
            </h3>
            <p className="text-xs text-brand-text-soft">
              Pode carregar ficheiros (PDF/Word) no nível do evento ou em datas específicas. Os documentos carregados na <strong>"Biblioteca Global"</strong> podem ser reutilizados em diferentes formações.
            </p>
          </div>

          <div className="space-y-2">
            <h3 className="font-bold text-brand-dark flex items-center gap-2">
              <ExternalLink size={16} className="text-brand-dark" /> 3.3 Links e Tipos de Sessão
            </h3>
            <p className="text-xs text-brand-text-soft">
              Cada sessão pode ser marcada como <strong>"Presencial"</strong> ou <strong>"À Distância"</strong>. 
              Para sessões à distância, insira o link da reunião (Webex/Zoom) que será enviado automaticamente por email aos inscritos.
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-6 border-t border-brand-border mt-6">
        <div className="space-y-2">
          <h4 className="text-[10px] uppercase font-bold text-brand-accent tracking-tighter">Eventos Modelo</h4>
          <p className="text-[11px] text-brand-text-soft italic">
            Pode converter qualquer evento em <strong>"Modelo"</strong> para duplicar rapidamente formações recorrentes no futuro, mantendo toda a estrutura de datas e documentos.
          </p>
        </div>
        <div className="space-y-2">
          <h4 className="text-[10px] uppercase font-bold text-brand-accent tracking-tighter">Limites e Restrições</h4>
          <p className="text-[11px] text-brand-text-soft italic">
            Configure lotações máximas por data e restrições por <strong>Cargo</strong> ou <strong>Tribunal</strong> para garantir que apenas o público-alvo se inscreve na ação.
          </p>
        </div>
        <div className="space-y-2">
          <h4 className="text-[10px] uppercase font-bold text-brand-accent tracking-tighter">Exportação de Listagens</h4>
          <p className="text-[11px] text-brand-text-soft italic">
            Exporte a lista de inscritos de qualquer formação para Excel, incluindo detalhes de contacto e confirmação de presença (check-in eletrónico).
          </p>
        </div>
      </div>
    </section>

    {/* --- AJUDA --- */}
    <section className="bg-brand-dark p-8 text-white space-y-4">
      <div className="flex items-center gap-3 border-b border-white/20 pb-2">
        <BookOpen className="text-brand-accent" size={20} />
        <h2 className="text-xl font-serif italic uppercase tracking-widest text-[14px]">4. Resolução de Problemas</h2>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-8 text-[11px]">
        <div className="space-y-3">
          <p className="font-bold border-l-2 border-brand-accent pl-2">Não consigo ver um evento?</p>
          <p className="opacity-80">Verifique se o seu perfil (Cargo e Tribunal) cumpre as restrições definidas pelo administrador para essa formação.</p>
        </div>
        <div className="space-y-3">
          <p className="font-bold border-l-2 border-brand-accent pl-2">Email de confirmação não recebido?</p>
          <p className="opacity-80">Verifique a pasta de SPAM. O sistema envia emails automáticos de <em>"no_reply@csm.org.pt"</em> imediatamente após a inscrição.</p>
        </div>
      </div>
    </section>

    <footer className="text-center pt-10 border-t border-brand-border">
      <p className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft">© 2026 Conselho Superior da Magistratura • Unidade de Formação</p>
    </footer>
  </div>
);
