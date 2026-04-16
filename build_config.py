import os
import re
import base64

env_file = '.env'
template_file = 'src/js/firebase-config.template.js'
output_file = 'src/js/firebase-config.js'

def load_env():
    env_vars = {}
    if not os.path.exists(env_file):
        print(f"Warning: {env_file} not found.")
        return env_vars
    
    with open(env_file, 'r') as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith('#'):
                continue
            
            # Format: KEY="VALUE" ignoring trailing commas if any
            match = re.match(r'^([A-Z_]+)\s*=\s*"?([^",]*)"?,?', line)
            if match:
                env_vars[match.group(1)] = match.group(2)
    return env_vars

def build():
    env_vars = load_env()
    
    if not os.path.exists(template_file):
        print(f"Error: {template_file} not found!")
        return

    with open(template_file, 'r') as f:
        content = f.read()

    # Never embed raw API key in the generated file. We still need it at runtime,
    # but we store it obfuscated to avoid showing the literal key string in DevTools Sources.
    api_key = env_vars.get('FIREBASE_API_KEY', '')
    if api_key:
        env_vars['FIREBASE_API_KEY_B64'] = base64.b64encode(api_key.encode('utf-8')).decode('ascii')
    else:
        env_vars.setdefault('FIREBASE_API_KEY_B64', '')

    # Replace placeholders
    for key, value in env_vars.items():
        content = content.replace(f"{{{{{key}}}}}", value)

    with open(output_file, 'w') as f:
        f.write(content)
        
    print(f"Successfully generated {output_file} from {template_file}")

if __name__ == '__main__':
    build()
