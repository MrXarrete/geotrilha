# GeoTrilha

App de campo para trilhas e mapeamento geológico: mapa com GPS, imagem de satélite offline, PDF georreferenciado (como o Avenza), pontos, fichas de afloramento com fotos georreferenciadas, gravação de trilha e desenho de linhas e polígonos.

É um web app instalável (PWA): funciona no Android e no iPhone, sem loja de apps, e roda offline depois de aberto uma vez. Todos os dados ficam no celular de quem usa.

## 1. Publicar (uma vez só, grátis)

O app precisa de um endereço https. O jeito mais simples é o GitHub Pages.

**Pelo computador**

1. Entre em github.com (crie uma conta, se não tiver).
2. Clique em **New repository**, dê o nome `geotrilha`, deixe **Public** e clique em **Create repository**.
3. Na página do repositório, clique em **uploading an existing file**.
4. Descompacte o .zip e arraste **todos os arquivos** (não a pasta) para a página. Clique em **Commit changes**.
5. Vá em **Settings › Pages**. Em "Branch", escolha **main** e **/(root)**, e clique em **Save**.
6. Em 1–2 minutos o endereço aparece no topo dessa página: `https://SEU-USUARIO.github.io/geotrilha/`

**Pelo celular**: o caminho é o mesmo pelo navegador (github.com). Descompacte o .zip no app Arquivos e, no passo 4, selecione todos os arquivos de uma vez.

Alternativa sem GitHub: em app.netlify.com/drop, arraste a pasta descompactada (pede uma conta grátis para manter o site no ar).

Mande o endereço para o pessoal da trilha: cada um instala no próprio celular.

## 2. Instalar no celular

- **Android (Chrome):** abra o endereço, toque em ⋮ › **Instalar app** (ou "Adicionar à tela inicial").
- **iPhone (Safari):** abra o endereço, toque em Compartilhar › **Adicionar à Tela de Início**.

Abra sempre pelo ícone. Na primeira vez, permita a localização.

## 3. Antes de ir a campo (com internet)

- **Baixe a área:** Mapas › *Baixar área visível*. Vem a imagem Sentinel-2 (10 m) e o modelo de relevo, que alimenta a altitude do terreno, o relevo sombreado e as curvas de nível.
- **Mapa em PDF (opcional):** Mapas › *Adicionar PDF georreferenciado*. O app transforma o PDF em mapa offline (leva de segundos a 1 minuto).
  - QGIS: no compositor de impressão, *Exportar como PDF* com **"Criar PDF geoespacial (GeoPDF)"** marcado.
  - ArcGIS: marque **"Exportar informações de georreferência"**.
  - Aceita os dois padrões de GeoPDF (ISO 32000 e OGC), em UTM ou geográficas, com SIRGAS 2000, WGS 84, SAD69 e Córrego Alegre.
  - Para ter imagem de alta resolução offline, monte o mapa da área no QGIS com a imagem que quiser e exporte em PDF geoespacial.

## 4. No campo

- **Ponto:** nome, categoria (água, mirante, acampamento, perigo…), descrição e fotos.
- **Afloramento:** ficha completa: código, autor, projeto, localização e altitude, acesso, tipo (lajedo, bloco rolado, matacão, barranco, corte de estrada, drenagem…), dimensões, exposição, grau de intemperismo (W1–W6), grupo litológico, rocha, cor, granulação, estrutura, textura, mineralogia, descrição, medidas estruturais (Clar ou strike/dip; linhas em rumo/caimento), amostra, fotos e observações. O botão *Repetir* copia tipo e litologia do afloramento anterior.
- Os dois podem ser marcados no mapa geral ou em cima do PDF, na posição do GPS ou na mira.
- **Fotos:** saem com latitude, longitude e altitude gravadas no próprio arquivo (EXIF GPS).
- **Altitude:** o app registra a do GPS e a do terreno (modelo SRTM, ~30 m). Na ficha você escolhe qual usar.
- **Trilha:** grava o caminho, com distância, tempo e subida acumulada.
- **Desenhar:** linhas e polígonos tocando no mapa, pela mira ou caminhando (vértice no GPS), com comprimento e área.
- **Ir até:** abra um ponto e toque em *Ir até* para ver distância e rumo.

## 5. Depois

Menu › **Exportar**:

- **Google Earth (.kmz)** com as fotos dentro.
- **QGIS (.geojson)** com todos os campos da ficha.
- **GPX** para outros apps de GPS.
- **Planilhas (.csv)**: afloramentos, medidas estruturais (prontas para estereograma) e pontos.
- **Pacote completo (.zip)**: tudo isso, as fotos e um backup. O backup também serve para passar os pontos para os amigos: eles usam Menu › **Importar**.

Também dá para importar KML, KMZ, GPX, GeoJSON e shapefile (.zip) como camada de referência ou como dados editáveis.

## Limitações

- A imagem de satélite que pode ser baixada é a Sentinel-2, de 10 m. Google e Esri não permitem baixar as imagens deles para uso offline em outros apps. Com internet, o mapa "Satélite" mostra a imagem de alta resolução da Esri.
- A gravação de trilha só funciona com a tela ligada e o app aberto, porque é uma limitação de apps de navegador. O app mantém a tela acesa durante a gravação.
- Os dados ficam só no aparelho. Faça o *Pacote completo* de vez em quando e guarde no Drive.

## Atualizar o app

Substitua os arquivos no repositório pelos novos. Na próxima abertura, o app mostra "Nova versão disponível": é só tocar em Atualizar. Os dados não são apagados.

## Créditos

Imagem offline: EOxCloudless 2025 (Sentinel-2), EOX IT Services GmbH, licença CC BY-NC-SA 4.0 para uso não comercial; contém dados Copernicus Sentinel modificados. Imagem online: Esri World Imagery (Esri, Maxar, Earthstar Geographics). Mapas: © colaboradores do OpenStreetMap; OpenTopoMap (CC-BY-SA). Elevação: Terrain Tiles (AWS Open Data; SRTM e outras fontes). Bibliotecas: veja `TERCEIROS.txt`.
