import {Wallet} from 'ethers';
import {readFile,writeFile,link,unlink,stat} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
export async function loadVault({directory='/data',password=process.env.INK_VAULT_PASSWORD}={}){
 if(typeof password!=='string'||password.length<32)throw Error('vault password required');
 const mount=process.env.RAILWAY_VOLUME_MOUNT_PATH;
 if(mount!==directory)throw Error('persistent volume required');
 if(!(await stat(directory)).isDirectory())throw Error('invalid vault directory');
 const file=directory+'/ink-wallet.json';
 try{return await Wallet.fromEncryptedJson(await readFile(file,'utf8'),password);}
 catch(e){if(e.code!=='ENOENT')throw Error('existing vault cannot be opened');}
 const wallet=Wallet.createRandom();
 const temp=file+'.'+randomUUID();
 try{await writeFile(temp,await wallet.encrypt(password),{mode:0o600,flag:'wx'});
 try{await link(temp,file);}catch(e){if(e.code!=='EEXIST')throw e;}
 }finally{await unlink(temp).catch(()=>{});}
 return await Wallet.fromEncryptedJson(await readFile(file,'utf8'),password);
}
