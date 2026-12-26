import type { ContentUnitType, Niche } from "@modo/contracts";
import type { ContentObjective } from "@modo/contracts/content";

/**
 * Biblioteca curada de referências por nicho (protótipo P1 — trial novo).
 *
 * Cada referência é uma ESTRUTURA genérica (ângulo, gancho, batidas, CTA),
 * escrita pela Modo. Não contém texto, imagem, marca nem claim de terceiros:
 * a peça final é gerada para a marca do cliente, com a memória dela.
 */
export interface ReferenceStructure {
  id: string;
  title: string;
  angle: string;
  hookStructure: string;
  beats: string[];
  ctaStructure: string;
  contentType: ContentUnitType;
  objective: ContentObjective;
  channel: string;
}

type ReferenceSeed = Omit<ReferenceStructure, "id">;

const seeds: Record<Niche, ReferenceSeed[]> = {
  saude_estetica: [
    {
      title: "O erro que trava seu resultado",
      angle: "Nomear o erro comum do público e mostrar o ajuste simples.",
      hookStructure: "Se você faz [hábito comum], é por isso que [resultado] não vem.",
      beats: ["Erro comum", "Por que ele atrapalha", "O ajuste certo", "O que muda na prática"],
      ctaStructure: "Salvar para revisar antes da próxima sessão e chamar no direct para avaliar o caso.",
      contentType: "carousel",
      objective: "educacao",
      channel: "Instagram",
    },
    {
      title: "Antes de decidir, pergunte isto",
      angle: "Checklist de perguntas que o cliente deveria fazer antes de fechar.",
      hookStructure: "Antes de fechar [procedimento], faça estas 3 perguntas.",
      beats: ["Pergunta 1 e por quê", "Pergunta 2 e por quê", "Pergunta 3 e por quê", "Como respondemos aqui"],
      ctaStructure: "Compartilhar com quem está pesquisando e agendar uma avaliação.",
      contentType: "carousel",
      objective: "autoridade",
      channel: "Instagram",
    },
    {
      title: "Bastidor em 30 segundos",
      angle: "Mostrar o cuidado invisível por trás do atendimento.",
      hookStructure: "O que ninguém vê antes de você deitar na maca.",
      beats: ["Preparação", "Cuidado com detalhe", "Momento do atendimento", "Convite leve"],
      ctaStructure: "Seguir para ver a rotina e chamar para conhecer o espaço.",
      contentType: "short_video_script",
      objective: "relacionamento",
      channel: "Instagram",
    },
  ],
  servicos_profissionais: [
    {
      title: "O custo de adiar",
      angle: "Mostrar, sem alarmismo, o que a demora custa para o cliente.",
      hookStructure: "Adiar [decisão] parece economizar. Na prática, custa [consequência].",
      beats: ["Situação comum", "Custo invisível", "Como evitar", "Primeiro passo"],
      ctaStructure: "Chamar para uma conversa de diagnóstico sem compromisso.",
      contentType: "static_post",
      objective: "demanda",
      channel: "LinkedIn",
    },
    {
      title: "Mito × prática",
      angle: "Desmontar um mito do setor com a prática real de quem executa.",
      hookStructure: "[Mito comum] não é verdade — e isso muda sua decisão.",
      beats: ["O mito", "O que acontece na prática", "Exemplo genérico", "Regra simples para decidir"],
      ctaStructure: "Salvar e compartilhar com quem decide isso na empresa.",
      contentType: "carousel",
      objective: "autoridade",
      channel: "LinkedIn",
    },
    {
      title: "Como funciona, sem juridiquês",
      angle: "Explicar o processo em passos que qualquer cliente entende.",
      hookStructure: "Contratar [serviço] é mais simples do que parece: são 3 passos.",
      beats: ["Passo 1", "Passo 2", "Passo 3", "O que você recebe no fim"],
      ctaStructure: "Pedir a explicação completa pelo direct ou e-mail.",
      contentType: "carousel",
      objective: "educacao",
      channel: "LinkedIn",
    },
  ],
  imoveis: [
    {
      title: "O que olhar além da foto",
      angle: "Ensinar o comprador a avaliar o que a foto do anúncio não mostra.",
      hookStructure: "Foto bonita não conta tudo: olhe estes 4 pontos na visita.",
      beats: ["Ponto 1", "Ponto 2", "Ponto 3", "Ponto 4 e como conferir"],
      ctaStructure: "Salvar para a próxima visita e pedir a lista de imóveis que passam no teste.",
      contentType: "carousel",
      objective: "educacao",
      channel: "Instagram",
    },
    {
      title: "Bairro em 1 minuto",
      angle: "Apresentar o bairro como estilo de vida, não só metragem.",
      hookStructure: "Morar em [bairro] é isto aqui, no dia a dia.",
      beats: ["Manhã no bairro", "Comércio e serviços", "Lazer", "Para quem combina"],
      ctaStructure: "Chamar para conhecer opções no bairro.",
      contentType: "short_video_script",
      objective: "demanda",
      channel: "Instagram",
    },
    {
      title: "Conta honesta da compra",
      angle: "Transparência sobre custos além do preço do imóvel.",
      hookStructure: "O preço do imóvel não é o custo da compra. Olha a conta completa.",
      beats: ["Entrada", "Custos de escritura e registro", "Reserva de mudança", "Como se planejar"],
      ctaStructure: "Pedir uma simulação com os seus números.",
      contentType: "static_post",
      objective: "autoridade",
      channel: "Instagram",
    },
  ],
  varejo: [
    {
      title: "3 jeitos de usar o mesmo produto",
      angle: "Multiplicar o valor percebido mostrando usos diferentes.",
      hookStructure: "Um produto, três jeitos de usar que você não tinha pensado.",
      beats: ["Uso óbvio", "Uso criativo", "Uso que resolve um problema", "Qual combina com você"],
      ctaStructure: "Comentar o favorito e ver o produto na loja.",
      contentType: "short_video_script",
      objective: "conversao",
      channel: "Instagram",
    },
    {
      title: "Chegou reposição do queridinho",
      angle: "Prova social simples: o item que os clientes mais pedem voltou.",
      hookStructure: "Vocês pediram tanto que ele voltou.",
      beats: ["O pedido dos clientes", "Por que ele faz sucesso", "Como garantir o seu", "Prazo honesto"],
      ctaStructure: "Chamar no WhatsApp ou passar na loja antes que acabe de novo.",
      contentType: "static_post",
      objective: "conversao",
      channel: "Instagram",
    },
    {
      title: "Guia rápido de escolha",
      angle: "Ajudar a escolher entre opções sem empurrar a mais cara.",
      hookStructure: "Não sabe qual levar? Responde 2 perguntas e descobre.",
      beats: ["Pergunta 1", "Pergunta 2", "Mapa de respostas", "Recomendação por perfil"],
      ctaStructure: "Responder nos comentários e receber a indicação.",
      contentType: "carousel",
      objective: "relacionamento",
      channel: "Instagram",
    },
  ],
  educacao: [
    {
      title: "Aprenda em 1 minuto",
      angle: "Uma microaula completa, com começo, meio e aplicação.",
      hookStructure: "Em 1 minuto você entende [tema] de uma vez.",
      beats: ["O conceito em uma frase", "Exemplo do dia a dia", "Erro comum", "Exercício rápido"],
      ctaStructure: "Salvar para revisar e seguir para a próxima microaula.",
      contentType: "short_video_script",
      objective: "educacao",
      channel: "Instagram",
    },
    {
      title: "O que muda em 90 dias",
      angle: "Mostrar a jornada do aluno por marcos, sem promessa milagrosa.",
      hookStructure: "Não é sobre talento. É sobre o que acontece em 90 dias de constância.",
      beats: ["Semana 1", "Mês 1", "Mês 2", "Mês 3 e o próximo nível"],
      ctaStructure: "Conhecer o método e começar pela aula experimental.",
      contentType: "carousel",
      objective: "demanda",
      channel: "Instagram",
    },
    {
      title: "Pergunta que todo aluno faz",
      angle: "Responder a dúvida mais frequente com clareza e acolhimento.",
      hookStructure: "A pergunta que mais ouço de quem está começando é esta.",
      beats: ["A dúvida", "A resposta direta", "O porquê", "Como praticar hoje"],
      ctaStructure: "Deixar a sua dúvida nos comentários para a próxima resposta.",
      contentType: "static_post",
      objective: "relacionamento",
      channel: "Instagram",
    },
  ],
  creator: [
    {
      title: "O que eu faria começando hoje",
      angle: "Autoridade por experiência: o roteiro que você seguiria do zero.",
      hookStructure: "Se eu começasse hoje em [tema], faria exatamente isto.",
      beats: ["Primeiro movimento", "O que eu evitaria", "Onde eu investiria tempo", "O sinal de que está funcionando"],
      ctaStructure: "Seguir para acompanhar a série e salvar o roteiro.",
      contentType: "carousel",
      objective: "autoridade",
      channel: "Instagram",
    },
    {
      title: "Bastidor sem filtro",
      angle: "Humanizar mostrando o processo real, incluindo o tropeço.",
      hookStructure: "Isso aqui quase não saiu. Olha o que aconteceu.",
      beats: ["O plano", "O tropeço", "O ajuste", "O aprendizado"],
      ctaStructure: "Comentar se já passou por algo parecido.",
      contentType: "short_video_script",
      objective: "relacionamento",
      channel: "Instagram",
    },
    {
      title: "Opinião impopular fundamentada",
      angle: "Posicionamento claro sobre um consenso do nicho, com argumento.",
      hookStructure: "Vou falar o que ninguém no [nicho] quer ouvir.",
      beats: ["O consenso", "Onde ele falha", "Minha leitura", "Quando o consenso vale"],
      ctaStructure: "Discordar nos comentários com argumento — eu respondo.",
      contentType: "static_post",
      objective: "autoridade",
      channel: "Instagram",
    },
  ],
  outro: [
    {
      title: "O problema que você resolve",
      angle: "Nomear a dor do cliente melhor do que ele mesmo nomeia.",
      hookStructure: "Se [situação chata] acontece toda semana, o problema não é você.",
      beats: ["A situação", "Por que ela se repete", "A saída", "Primeiro passo"],
      ctaStructure: "Chamar para conversar sobre o seu caso.",
      contentType: "static_post",
      objective: "demanda",
      channel: "Instagram",
    },
    {
      title: "Como funciona em 3 passos",
      angle: "Reduzir o medo do desconhecido mostrando o processo.",
      hookStructure: "Trabalhar com a gente é assim, sem surpresa.",
      beats: ["Passo 1", "Passo 2", "Passo 3", "O que você recebe"],
      ctaStructure: "Pedir os detalhes pelo direct.",
      contentType: "carousel",
      objective: "educacao",
      channel: "Instagram",
    },
    {
      title: "Bastidor da semana",
      angle: "Mostrar gente de verdade fazendo o trabalho.",
      hookStructure: "Um pouco do que rolou por aqui esta semana.",
      beats: ["Momento 1", "Momento 2", "Momento 3", "Convite para acompanhar"],
      ctaStructure: "Seguir para ver os próximos bastidores.",
      contentType: "short_video_script",
      objective: "relacionamento",
      channel: "Instagram",
    },
  ],
};

export function referencesForNiche(niche: Niche): ReferenceStructure[] {
  return seeds[niche].map((seed, index) => ({ ...seed, id: `${niche}-${index + 1}` }));
}

/**
 * Monta o brief de adaptação. A referência entra só como estrutura;
 * fatos, oferta e voz vêm da memória da marca do cliente.
 */
export function buildAdaptationBrief(reference: ReferenceStructure, brandName: string): string {
  return [
    "PEDIDO CRIADO A PARTIR DE REFERÊNCIA CURADA DA MODO (adaptar para a minha marca).",
    `Marca: ${brandName}`,
    `Estrutura de referência: ${reference.title}`,
    `Ângulo: ${reference.angle}`,
    `Estrutura de gancho (reescrever com as palavras da marca): ${reference.hookStructure}`,
    `Batidas: ${reference.beats.join(" → ")}`,
    `Estrutura de CTA: ${reference.ctaStructure}`,
    "",
    "DIREÇÃO:",
    "Use apenas a estrutura acima como esqueleto. Todo o conteúdo — fatos, oferta, provas, exemplos e voz — deve vir da memória desta marca. Não copie texto, imagem, marca, depoimento nem promessa de terceiros. Não invente números, clientes, resultados ou condições que não estejam no contexto da marca. Entregue uma peça pronta para revisão e publicação manual pelo cliente.",
  ]
    .join("\n")
    .slice(0, 2000);
}
