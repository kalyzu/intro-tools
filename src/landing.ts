import { tools } from './tools';

const container = document.getElementById('tools')!;

for (const tool of tools) {
  const card = document.createElement('a');
  card.className = 'tool-card';
  card.href = tool.href;
  card.style.setProperty('--card-accent', tool.accent);

  const icon = document.createElement('img');
  icon.className = 'tool-icon';
  icon.src = tool.icon;
  icon.alt = '';
  icon.width = 40;
  icon.height = 40;

  const body = document.createElement('div');
  body.className = 'tool-body';

  const name = document.createElement('h2');
  name.className = 'tool-name';
  name.textContent = tool.name;

  const description = document.createElement('p');
  description.className = 'tool-description';
  description.textContent = tool.description;

  body.append(name, description);

  const arrow = document.createElement('span');
  arrow.className = 'tool-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = '→';

  card.append(icon, body, arrow);
  container.append(card);
}
