/* Simulador de la red de una máquina virtual (UT3, sección 3.8).
 *
 * Monta cada <div class="red-vm"> de la página. Lo que haya dentro del div (la pastilla «Simulador» y el título)
 * se conserva y pasa a la cabecera de la columna izquierda.
 * Mandos (izquierda): «Conectar a» (NAT, Adaptador puente, Adaptador sólo anfitrión), DHCP del aula encendido o
 * apagado e IP a mano (solo en puente con el DHCP apagado).
 * Derecha: el esquema de la red, que manda; debajo, «Estás en» (Ubuntu, Windows o el servidor), un terminal de una
 * sola orden y una frase de por qué. Pulsar un equipo del esquema le hace ping desde el equipo elegido. En el
 * terminal también se puede escribir: ping, ip a, ip route, ipconfig, clear.
 *
 * Lógica pura y sin DOM (se prueba con Node):
 *   RedVM.calcula(estado)              → IP, puerta de enlace y quién da la IP a Ubuntu
 *   RedVM.ping(estado, origen, ip)     → resultado ('ok' | 'ko' | 'nada'), salida, por qué, camino y dónde se pierde
 *   RedVM.destino(estado, origen, nodo)→ la IP que se usa al pulsar un equipo del esquema
 *   RedVM.orden(estado, origen, texto) → lo que contesta el terminal a una orden escrita
 *   RedVM.valida(ip, puerta)           → el formulario «IP a mano»
 * Sin animación con ?sinanim en la URL o con prefers-reduced-motion.
 * Autocontenido: no usa window.SOM. Las imágenes se buscan en img/ia/ (relativo a la página) o en data-img.
 * El SVG no lleva id: el carril de miniaturas de deck-stage los borra al clonar la diapositiva. */
(function () {
  'use strict';

  /* ================= 1. La red simulada (lógica pura) ================= */

  var ROUTER = '192.168.1.1', SERVIDOR = '192.168.1.10', WINDOWS = '192.168.1.25', INTERNET = '1.1.1.1';
  var NAT_IP = '10.0.2.15', NAT_PUERTA = '10.0.2.2';
  var HO_IP = '192.168.56.101', HO_WIN = '192.168.56.1', HO_DHCP = '192.168.56.100';
  var PUENTE_IP = '192.168.1.120';

  var MSG = {
    formato: 'Eso no es una dirección IP: son cuatro números de 0 a 255 separados por puntos.',
    reservada: 'La .0 y la .255 están reservadas: no se le pueden poner a un equipo.',
    especial: 'Las direcciones que empiezan por 0, por 127 o por un número mayor que 223 están reservadas: no se le pueden poner a un equipo.',
    mismaRed: 'La puerta de enlace tiene que estar en la misma red que la IP: los tres primeros números, iguales.',
    propia: 'La puerta de enlace no puede ser la propia máquina.'
  };
  var CORTAFUEGOS = 'El cortafuegos de Windows no contesta al ping, haya camino o no. Por eso el ping se hace siempre a Ubuntu o al servidor, nunca a un Windows.';
  var SIN_IP_DESTINO = 'Ubuntu no tiene IP: no hay ninguna dirección a la que mandar el ping.';

  function msgOcupada(ip) {
    var quien = ip === ROUTER ? 'el router' : ip === SERVIDOR ? 'el servidor' : 'tu Windows';
    return 'Esa IP ya la tiene ' + quien + '. Dos equipos no pueden tener la misma IP: elige otra.';
  }

  /* Cuatro números de 0 a 255 separados por puntos; devuelve el array o null */
  function lee(texto) {
    var m = /^\s*(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\s*$/.exec(texto == null ? '' : String(texto));
    if (!m) return null;
    var n = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    for (var i = 0; i < 4; i++) if (n[i] > 255) return null;
    return n;
  }
  function red3(ip) { return ip.split('.').slice(0, 3).join('.'); }
  /* 'privada' (10, 172.16-31, 192.168, 169.254), 'local' (127) o 'internet' */
  function clase(ip) {
    var n = ip.split('.').map(Number);
    if (n[0] === 127) return 'local';
    if (n[0] === 10 || (n[0] === 172 && n[1] >= 16 && n[1] <= 31) || (n[0] === 192 && n[1] === 168) || (n[0] === 169 && n[1] === 254)) return 'privada';
    return 'internet';
  }

  /* Comprueba el formulario «IP a mano». Devuelve { ok, ip, puerta } o { ok: false, campo, msg }. */
  function valida(ipTexto, puertaTexto) {
    var n = lee(ipTexto);
    if (!n) return { ok: false, campo: 'ip', msg: MSG.formato };
    if (n[0] === 0 || n[0] === 127 || n[0] > 223) return { ok: false, campo: 'ip', msg: MSG.especial };
    if (n[3] === 0 || n[3] === 255) return { ok: false, campo: 'ip', msg: MSG.reservada };
    var ip = n.join('.');
    if (ip === ROUTER || ip === SERVIDOR || ip === WINDOWS) return { ok: false, campo: 'ip', msg: msgOcupada(ip) };
    var pt = puertaTexto == null ? '' : String(puertaTexto).trim();
    if (!pt) return { ok: true, ip: ip, puerta: '' };
    var g = lee(pt);
    if (!g) return { ok: false, campo: 'puerta', msg: MSG.formato };
    var puerta = g.join('.');
    if (puerta === ip) return { ok: false, campo: 'puerta', msg: MSG.propia };
    if (red3(puerta) !== red3(ip)) return { ok: false, campo: 'puerta', msg: MSG.mismaRed };
    if (g[3] === 0 || g[3] === 255) return { ok: false, campo: 'puerta', msg: MSG.reservada };
    return { ok: true, ip: ip, puerta: puerta };
  }

  /* estado: { modo: 'nat' | 'puente' | 'anfitrion', dhcp: true | false, ip: 'a.b.c.d' | '', puerta: 'a.b.c.d' | '' }
     ip y puerta solo cuentan en puente con el DHCP apagado (son las ya aplicadas y validadas). */
  function calcula(estado) {
    var modo = estado.modo || 'nat';
    var dhcp = estado.dhcp !== false;
    var r = { modo: modo, dhcp: dhcp, ip: null, puerta: null, proto: null, red: null, da: 'nadie', dadaPor: '' };
    if (modo === 'nat') {
      r.ip = NAT_IP; r.puerta = NAT_PUERTA; r.proto = 'dhcp'; r.red = 'nat'; r.da = 'nat';
      r.dadaPor = 'IP dada por el NAT de VirtualBox';
    } else if (modo === 'anfitrion') {
      r.ip = HO_IP; r.proto = 'dhcp'; r.red = 'anfitrion'; r.da = 'vbox';
      r.dadaPor = 'IP dada por el DHCP de VirtualBox';
    } else if (dhcp) {
      r.ip = PUENTE_IP; r.puerta = ROUTER; r.proto = 'dhcp'; r.red = 'aula'; r.da = 'router';
      r.dadaPor = 'IP dada por el router del aula';
    } else if (estado.ip) {
      r.ip = estado.ip; r.puerta = estado.puerta || null; r.proto = 'static';
      r.red = red3(r.ip) === '192.168.1' ? 'aula' : 'otra'; r.da = 'mano';
      r.dadaPor = 'IP puesta a mano';
    } else {
      r.dadaPor = 'Nadie le ha dado una IP';
    }
    return r;
  }

  /* ---------- salidas de terminal: cadenas = líneas; { g: '…' } = comentario gris ---------- */
  function tiempoDe(dest) {
    if (clase(dest) === 'internet') return ['58', '44.8', '44.9'];
    return [dest === WINDOWS || dest === HO_WIN ? '128' : '64', '0.518', '0.497'];
  }
  function linuxOk(dest) {
    var t = tiempoDe(dest);
    return [
      '64 bytes from ' + dest + ': icmp_seq=1 ttl=' + t[0] + ' time=' + t[1] + ' ms',
      '64 bytes from ' + dest + ': icmp_seq=2 ttl=' + t[0] + ' time=' + t[2] + ' ms',
      '4 packets transmitted, 4 received, 0% packet loss'
    ];
  }
  var LINUX_INACCESIBLE = ['ping: connect: La red es inaccesible'];
  var LINUX_PERDIDA = [{ g: 'Pasan unos segundos sin ninguna respuesta.' }, '4 packets transmitted, 0 received, 100% packet loss'];
  function linuxDHU(origen) {
    return [
      'From ' + origen + ' icmp_seq=1 Destination Host Unreachable',
      'From ' + origen + ' icmp_seq=2 Destination Host Unreachable',
      '4 packets transmitted, 0 received, +4 errors, 100% packet loss'
    ];
  }
  function winOk(dest) {
    var l = clase(dest) === 'internet' ? 'Respuesta desde ' + dest + ': bytes=32 tiempo=44ms TTL=58'
      : 'Respuesta desde ' + dest + ': bytes=32 tiempo<1m TTL=' + (dest === WINDOWS || dest === HO_WIN || clase(dest) === 'local' ? '128' : '64');
    return [l, l, 'Paquetes: enviados = 4, recibidos = 4, perdidos = 0', '(0% perdidos),'];
  }
  var WIN_TIMEOUT = [
    'Tiempo de espera agotado para esta solicitud.', 'Tiempo de espera agotado para esta solicitud.',
    'Paquetes: enviados = 4, recibidos = 0, perdidos = 4', '(100% perdidos),'
  ];
  function winDHU(desde) {
    var l = 'Respuesta desde ' + desde + ': Host de destino inaccesible.';
    return [l, l, 'Paquetes: enviados = 4, recibidos = 4, perdidos = 0', '(0% perdidos),'];
  }

  /* Caminos del punto por el esquema: de cada equipo a su sitio en la red del aula */
  function subida(origen, c) {
    if (origen === 'windows') return ['W', 'T', 'BT'];
    if (origen === 'servidor') return ['S', 'BS'];
    return c.modo === 'nat' ? ['U', 'N', 'T', 'BT'] : ['U', 'T', 'BT'];
  }
  var BAJADA = { R: ['BR', 'R'], I: ['BR', 'R', 'I'], S: ['BS', 'S'], U: ['BT', 'T', 'U'], W: ['BT', 'T', 'W'], BX: ['BX'] };
  function camino(origen, c, hasta) {
    var a = subida(origen, c), b = BAJADA[hasta];
    if (a[a.length - 1] === b[0]) b = b.slice(1);
    return a.concat(b);
  }

  /* Windows como destino: hay camino y contesta. El cortafuegos de un Windows real va como aviso en la frase */
  var AVISO_CORTAFUEGOS = ' En un Windows real, el cortafuegos puede no contestar a este ping aunque haya camino.';
  function llegaAWindows(dest, porque, ruta) {
    return ok('linux', dest, porque + AVISO_CORTAFUEGOS, ruta, 'W');
  }
  function resultado(res, salida, porque, ruta, pierde, marca) {
    return { res: res, salida: salida, porque: porque, camino: ruta || [], pierde: pierde || null, marca: marca || null };
  }
  /* Ping de Linux (Ubuntu o el servidor) o de Windows, con la salida que toca */
  function ok(sistema, dest, porque, ruta, marca) {
    return resultado('ok', sistema === 'windows' ? winOk(dest) : linuxOk(dest), porque, ruta, null, marca);
  }
  function perdida(sistema, porque, ruta, pierde) {
    return resultado('ko', sistema === 'windows' ? WIN_TIMEOUT : LINUX_PERDIDA, porque, ruta, pierde, pierde);
  }

  var POR_QUE_DHU = function (dest) { return 'En el aula no hay ningún equipo con la IP ' + dest + '. Nadie contesta, y «Destination Host Unreachable» quiere decir que el equipo de destino no se encuentra.'; };
  var POR_QUE_WIN_DHU = '«Host de destino inaccesible» quiere decir que no ha contestado nadie, aunque Windows lo cuente como recibido.';
  function redInterna(dest) {
    var r = red3(dest);
    if (r === '10.0.2') return 'La red 10.0.2.x solo existe dentro de VirtualBox.';
    if (r === '192.168.56') return 'La red 192.168.56.x solo existe dentro del anfitrión.';
    return '';
  }

  /* ---------- el ping: origen 'ubuntu' | 'windows' | 'servidor', destino = IP ya validada ---------- */
  function ping(estado, origen, dest) {
    var c = calcula(estado);
    var ubu = c.ip;
    var ubuEnAula = !!ubu && c.modo === 'puente' && red3(ubu) === '192.168.1';
    var propias = origen === 'windows' ? [WINDOWS, HO_WIN] : origen === 'servidor' ? [SERVIDOR] : (ubu ? [ubu] : []);
    var yo = { ubuntu: 'U', windows: 'W', servidor: 'S' }[origen];
    var sistema = origen === 'windows' ? 'windows' : 'linux';

    // A sí mismo
    if (clase(dest) === 'local' || propias.indexOf(dest) >= 0) {
      return ok(sistema, dest, clase(dest) === 'local'
        ? 'Las direcciones 127.x son siempre la propia máquina: se contesta a sí misma.'
        : 'Es su propia IP: se contesta a sí mismo.', [yo], yo);
    }

    /* ---- desde Ubuntu ---- */
    if (origen === 'ubuntu') {
      if (!ubu) {
        return resultado('ko', LINUX_INACCESIBLE,
          'Sin DHCP, nadie le ha dado una IP a Ubuntu, y sin IP no puede mandar ni recibir nada. Solución: ponerle una IP a mano, o volver a NAT, donde la IP la da VirtualBox.', ['U'], 'U', 'U');
      }
      if (c.modo === 'anfitrion') {
        if (red3(dest) !== '192.168.56') {
          return resultado('ko', LINUX_INACCESIBLE, 'La red 192.168.56.x no tiene router: Ubuntu no tiene puerta de enlace y no puede salir de esa red.', ['U'], 'U', 'U');
        }
        if (dest === HO_WIN) return llegaAWindows(dest, 'Windows tiene una tarjeta en la red de Ubuntu, la Host-Only, con la 192.168.56.1: los tres primeros números son iguales.', ['U', 'UB', 'HB', 'H', 'W']);
        if (dest === HO_DHCP) return ok('linux', dest, 'El DHCP de VirtualBox está en la misma red que Ubuntu, la 192.168.56.x: los tres primeros números son iguales.', ['U', 'UB', 'DB', 'D'], 'D');
        return resultado('ko', linuxDHU(ubu), 'En la red 192.168.56.x no hay ningún equipo con la IP ' + dest + ': nadie contesta.', ['U', 'UB', 'HX'], 'HX', 'HX');
      }
      if (c.modo === 'nat') {
        if (dest === WINDOWS || dest === HO_WIN) return llegaAWindows(dest, 'Ubuntu manda el ping al router virtual de VirtualBox, que está dentro del propio Windows, y este se lo entrega.', ['U', 'N', 'T', 'W']);
        if (dest === NAT_PUERTA) return ok('linux', dest, 'La 10.0.2.2 es el router virtual de VirtualBox. Está dentro del anfitrión, así que el ping no llega a salir del PC.', ['U', 'N'], 'N');
        if (red3(dest) === '10.0.2') {
          return resultado('ko', linuxDHU(ubu), 'En la red 10.0.2.x de VirtualBox solo están Ubuntu y el router virtual, la 10.0.2.2. Nadie tiene la IP ' + dest + '.', ['U', 'UX'], 'UX', 'UX');
        }
        var fuera = 'Ubuntu manda el ping al router virtual de VirtualBox, y este lo saca por la tarjeta de red del anfitrión. ';
        if (clase(dest) === 'internet') return ok('linux', dest, fuera + 'Fuera, el ping llega con la IP del anfitrión, la 192.168.1.25.', camino('ubuntu', c, 'I'), 'I');
        if (dest === ROUTER) return ok('linux', dest, fuera + 'El router del aula recibe el ping desde la 192.168.1.25, la IP del anfitrión, y le contesta.', camino('ubuntu', c, 'R'), 'R');
        if (dest === SERVIDOR) return ok('linux', dest, fuera + 'El servidor recibe el ping desde la 192.168.1.25, la IP del anfitrión, y le contesta.', camino('ubuntu', c, 'S'), 'S');
        var hastaNat = red3(dest) === '192.168.1' ? 'BX' : red3(dest) === '192.168.56' ? null : 'R';
        return perdida('linux', 'No hay ningún equipo con esa IP al alcance de Ubuntu.', hastaNat ? camino('ubuntu', c, hastaNat) : ['U', 'N', 'T'], hastaNat || 'T');
      }
      // Adaptador puente
      var propia = red3(ubu), g = c.puerta;
      var enRed = red3(dest) === propia;
      if (enRed && ubuEnAula) {
        if (dest === WINDOWS) return llegaAWindows(dest, 'Ubuntu y Windows están en la misma red, la del aula: los tres primeros números de sus IP son iguales.', ['U', 'T', 'W']);
        if (dest === ROUTER) return ok('linux', dest, 'La 192.168.1.1 es el router del aula, y está en la misma red que Ubuntu: los tres primeros números son iguales.', camino('ubuntu', c, 'R'), 'R');
        if (dest === SERVIDOR) return ok('linux', dest, 'Ubuntu y el servidor están en la misma red, la del aula: los tres primeros números de sus IP son iguales.', camino('ubuntu', c, 'S'), 'S');
        return resultado('ko', linuxDHU(ubu), POR_QUE_DHU(dest), camino('ubuntu', c, 'BX'), 'BX', 'BX');
      }
      if (enRed) {
        return resultado('ko', linuxDHU(ubu), 'En el aula no hay ningún equipo de la red ' + propia + '.x. Ubuntu está enchufada al aula, pero con una dirección de otra red, y nadie la encuentra.', camino('ubuntu', c, 'BX'), 'BX', 'BX');
      }
      // destino fuera de su red: hace falta la puerta de enlace
      if (!g) {
        return resultado('ko', LINUX_INACCESIBLE, ubuEnAula
          ? 'Ubuntu tiene una IP del aula y llega a los equipos del aula. Pero sin puerta de enlace no tiene por dónde salir de su red.'
          : 'La IP ' + ubu + ' no es de la red del aula (192.168.1.x). Además, Ubuntu no tiene puerta de enlace, así que no tiene por dónde salir de su red.', ['U'], 'U', 'U');
      }
      if (!ubuEnAula || [ROUTER, SERVIDOR, WINDOWS].indexOf(g) < 0) {
        return resultado('ko', linuxDHU(ubu), ubuEnAula
          ? 'En el aula no hay ningún equipo con la IP ' + g + ', la puerta de enlace que has puesto. Sin una puerta de enlace que exista, el ping no tiene por dónde salir.'
          : 'La IP ' + ubu + ' no es de la red del aula (192.168.1.x). La puerta de enlace ' + g + ' tampoco existe en el aula, y el ping no tiene por dónde salir.', camino('ubuntu', c, 'BX'), 'BX', 'BX');
      }
      if (g === SERVIDOR) {
        return perdida('linux', 'La puerta de enlace que has puesto, la 192.168.1.10, es el servidor, no un router. El servidor recibe el ping, pero no lo pasa a ninguna otra red.', camino('ubuntu', c, 'S'), 'S');
      }
      if (g === WINDOWS) {
        return perdida('linux', 'La puerta de enlace que has puesto, la 192.168.1.25, es tu Windows, que no es un router. Windows recibe el ping, pero no lo pasa a ninguna otra red.', ['U', 'T', 'W'], 'W');
      }
      // puerta = router del aula
      if (clase(dest) === 'internet') return ok('linux', dest, 'Ubuntu es un equipo más del aula. Manda el ping a su puerta de enlace, el router del aula, y el router lo saca a internet.', camino('ubuntu', c, 'I'), 'I');
      return perdida('linux', redInterna(dest)
        ? 'Esa red solo existe dentro de un PC: desde el aula no se llega. El router no tiene por dónde llevar el ping, y allí se pierde.'
        : 'En el aula no hay ninguna red ' + red3(dest) + '.x. El router no tiene por dónde llevar el ping, y allí se pierde.', camino('ubuntu', c, 'R'), 'R');
    }

    /* ---- desde Windows (192.168.1.25 y, por la tarjeta Host-Only, 192.168.56.1) ---- */
    if (origen === 'windows') {
      if (red3(dest) === '192.168.1') {
        if (dest === ROUTER) return ok('windows', dest, 'Windows y el router están en la misma red, la del aula: los tres primeros números son iguales.', camino('windows', c, 'R'), 'R');
        if (dest === SERVIDOR) return ok('windows', dest, 'Windows y el servidor están en la misma red, la del aula: los tres primeros números son iguales.', camino('windows', c, 'S'), 'S');
        if (ubuEnAula && dest === ubu) return ok('windows', dest, 'Ubuntu es un equipo más del aula, con una IP de la misma red que Windows. El ping le llega a través de la tarjeta de red del anfitrión.', ['W', 'T', 'U'], 'U');
        return resultado('ko', winDHU(WINDOWS), 'En el aula no hay ningún equipo con la IP ' + dest + '. ' + POR_QUE_WIN_DHU, camino('windows', c, 'BX'), 'BX', 'BX');
      }
      if (red3(dest) === '192.168.56') {
        if (c.modo === 'anfitrion' && dest === HO_IP) return ok('windows', dest, 'Windows tiene una tarjeta en esa red, la Host-Only, con la 192.168.56.1. Por ella llega a Ubuntu.', ['W', 'H', 'HB', 'UB', 'U'], 'U');
        if (c.modo === 'anfitrion' && dest === HO_DHCP) return ok('windows', dest, 'Windows tiene una tarjeta en la red 192.168.56.x, la Host-Only, y por ella llega al DHCP de VirtualBox.', ['W', 'H', 'HB', 'DB', 'D'], 'D');
        var esUbu = c.modo === 'puente' && dest === ubu;
        var texto = esUbu
          ? 'La IP ' + dest + ' es de la red 192.168.56.x. Windows manda el ping por su tarjeta Host-Only, pero Ubuntu no está en esa red: está enchufada al aula. ' + POR_QUE_WIN_DHU
          : 'En la red 192.168.56.x no hay ningún equipo con la IP ' + dest + '. ' + POR_QUE_WIN_DHU;
        return c.modo === 'anfitrion'
          ? resultado('ko', winDHU(HO_WIN), texto, ['W', 'H', 'HB', 'HX'], 'HX', 'HX')
          : resultado('ko', winDHU(HO_WIN), texto, ['W'], 'W', 'W');
      }
      if (clase(dest) === 'internet') return ok('windows', dest, 'Windows manda el ping a su puerta de enlace, el router del aula, y el router lo saca a internet.', camino('windows', c, 'I'), 'I');
      var porqueW = red3(dest) === '10.0.2'
        ? 'La red 10.0.2.x solo existe dentro de VirtualBox. Windows no tiene ninguna tarjeta en esa red, así que manda el ping a su router, y allí se pierde.'
        : (c.modo === 'puente' && dest === ubu
          ? 'La IP no es de la red del aula (192.168.1.x). Ubuntu está enchufada al aula, pero con una dirección de otra red, y nadie la encuentra. Windows manda el ping a su router, y allí se pierde.'
          : 'Windows no tiene ninguna tarjeta en la red ' + red3(dest) + '.x, así que manda el ping a su router, y allí se pierde.');
      return perdida('windows', porqueW, camino('windows', c, 'R'), 'R');
    }

    /* ---- desde el servidor (192.168.1.10, puerta 192.168.1.1) ---- */
    if (dest === WINDOWS) return llegaAWindows(dest, 'El servidor y Windows están en la misma red, la del aula: los tres primeros números de sus IP son iguales.', camino('servidor', c, 'W'));
    if (red3(dest) === '192.168.1') {
      if (dest === ROUTER) return ok('linux', dest, 'El servidor y el router están en la misma red, la del aula: los tres primeros números son iguales.', camino('servidor', c, 'R'), 'R');
      if (ubuEnAula && dest === ubu) return ok('linux', dest, 'Ubuntu es un equipo más del aula, con una IP de la misma red que el servidor. Por eso el servidor llega a ella.', camino('servidor', c, 'U'), 'U');
      return resultado('ko', linuxDHU(SERVIDOR), POR_QUE_DHU(dest), camino('servidor', c, 'BX'), 'BX', 'BX');
    }
    if (clase(dest) === 'internet') return ok('linux', dest, 'El servidor manda el ping a su puerta de enlace, el router del aula, y el router lo saca a internet.', camino('servidor', c, 'I'), 'I');
    var interna = redInterna(dest);
    var porqueS = c.modo === 'puente' && dest === ubu
      ? 'La IP no es de la red del aula (192.168.1.x). Ubuntu está enchufada al aula, pero con una dirección de otra red. El servidor manda el ping al router del aula, y allí se pierde.'
      : 'El servidor no tiene ninguna tarjeta en la red ' + red3(dest) + '.x' + (interna ? ', que ' + interna.replace(/^La red [\d.x]+ /, '').replace(/\.$/, '') : '') + '. Manda el ping al router del aula, y allí se pierde.';
    return perdida('linux', porqueS, camino('servidor', c, 'R'), 'R');
  }

  /* La IP que se usa al pulsar un equipo del esquema (null si ese equipo no tiene IP) */
  function destino(estado, origen, nodo) {
    var c = calcula(estado);
    if (nodo === 'I') return INTERNET;
    if (nodo === 'R') return ROUTER;
    if (nodo === 'S') return SERVIDOR;
    if (nodo === 'N') return NAT_PUERTA;
    if (nodo === 'W') return origen === 'ubuntu' && c.modo === 'anfitrion' ? HO_WIN : WINDOWS;
    if (nodo === 'U') return c.ip;
    return null;
  }

  /* ---------- el terminal: lo que contesta a una orden escrita ---------- */
  var PROMPT = { ubuntu: 'lucia@ubuntu-lucia:~$', windows: 'C:\\>', servidor: 'admin@servidor:~$' };
  function ipA(origen, c) {
    if (origen === 'servidor') return ['2: eno1: <BROADCAST,MULTICAST,UP,LOWER_UP>', '    inet 192.168.1.10/24 brd 192.168.1.255 …'];
    var l = ['2: enp0s3: <BROADCAST,MULTICAST,UP,LOWER_UP>'];
    l.push(c.ip ? '    inet ' + c.ip + '/24 brd ' + red3(c.ip) + '.255 …' : { g: 'Sin línea inet: no hay IP.' });
    return l;
  }
  function ipRoute(origen, c) {
    if (origen === 'servidor') return ['default via 192.168.1.1 dev eno1 proto static …', '192.168.1.0/24 dev eno1 proto kernel …'];
    if (!c.ip) return [{ g: 'ip route no escribe nada: no hay IP ni puerta de enlace.' }];
    var l = [];
    if (c.puerta) l.push('default via ' + c.puerta + ' dev enp0s3 proto ' + c.proto + ' …');
    l.push(red3(c.ip) + '.0/24 dev enp0s3 proto kernel …');
    if (!c.puerta) l.push({ g: 'Sin línea default via: no hay puerta de enlace.' });
    return l;
  }
  var IPCONFIG = [
    'Adaptador de Ethernet Ethernet:',
    '   Dirección IPv4. . . . . . . . . . : 192.168.1.25',
    '   Puerta de enlace predeterminada . : 192.168.1.1',
    'Adaptador de Ethernet VirtualBox Host-Only Network:',
    '   Dirección IPv4. . . . . . . . . . : 192.168.56.1'
  ];

  /* Devuelve { tipo: 'nada' | 'limpia' | 'salida' | 'ping', salida, ip } */
  function orden(estado, origen, texto) {
    var t = String(texto == null ? '' : texto).trim().replace(/\s+/g, ' ');
    var linux = origen !== 'windows';
    if (!t) return { tipo: 'nada' };
    if (/^(clear|cls)$/i.test(t)) return { tipo: 'limpia' };
    var p = /^ping(?: -[cn] \d+)?(?: (\S+))?$/i.exec(t);
    if (p) {
      if (!p[1]) return { tipo: 'salida', salida: [{ g: 'Falta la IP. Por ejemplo: ' + (linux ? 'ping -c 4 192.168.1.1' : 'ping 192.168.1.1') + '.' }] };
      var n = lee(p[1]);
      if (!n) {
        return { tipo: 'salida', salida: [{ g: /[a-z]/i.test(p[1])
          ? 'En este simulador no hay DNS: escribe la IP. Por ejemplo, la de internet: 1.1.1.1.'
          : MSG.formato }] };
      }
      if (n[0] === 0 || n[0] >= 224 || n[3] === 0 || n[3] === 255) return { tipo: 'salida', salida: [{ g: 'Esa dirección no es la de ningún equipo: prueba con otra.' }] };
      return { tipo: 'ping', ip: n.join('.') };
    }
    var c = calcula(estado);
    if (linux && /^ip (a|addr|address)( show( \S+)?)?$/i.test(t)) return { tipo: 'salida', salida: ipA(origen, c) };
    if (linux && /^ip (r|route)( show)?$/i.test(t)) return { tipo: 'salida', salida: ipRoute(origen, c) };
    if (!linux && /^ipconfig( \/all)?$/i.test(t)) return { tipo: 'salida', salida: IPCONFIG };
    return { tipo: 'salida', salida: [{ g: linux ? 'Aquí funcionan ping, ip a e ip route.' : 'Aquí funcionan ping e ipconfig.' }] };
  }

  var RedVM = { calcula: calcula, ping: ping, destino: destino, orden: orden, valida: valida, MSG: MSG, CORTAFUEGOS: CORTAFUEGOS, SIN_IP_DESTINO: SIN_IP_DESTINO };
  var raiz = typeof window !== 'undefined' ? window : globalThis;
  raiz.RedVM = RedVM;
  if (typeof module !== 'undefined' && module.exports) module.exports = RedVM;
  if (typeof document === 'undefined') return;

  /* ================= 2. El simulador en la diapositiva ================= */

  var C = {
    aula: '#6D3FC0', nat: '#9C5A14', anfitrion: '#0880A2', otra: '#6B7489',
    navy: '#15356B', muted: '#485168', ko: '#C0392B', ok: '#1E8E5A', yellow: '#F4C20D', sky: '#4F8AE0', caja: '#EEF3FB',
    ubuntu: '#FF9466', windows: '#0B4AB5', servidor: '#5B6B86'
  };
  var LEYENDA = [['aula', 'Red del aula · 192.168.1.x'], ['nat', 'NAT de VirtualBox · 10.0.2.x'], ['anfitrion', 'Solo anfitrión · 192.168.56.x'], ['otra', 'Otra red']];
  var SANS = "'Plus Jakarta Sans', system-ui, sans-serif";
  var MONO = "'JetBrains Mono', Consolas, monospace";

  /* Puntos del esquema (viewBox 1000 × 470) por los que pasa el ping */
  var NODOS = {
    U: [348, 384], N: [538, 384], T: [708, 260], W: [480, 260], H: [480, 333], HB: [480, 428], UB: [348, 428],
    D: [730, 333], DB: [730, 428], HX: [610, 428], BT: [708, 178], BR: [595, 178], R: [595, 50], I: [798, 50],
    BS: [918, 178], S: [918, 256], BX: [300, 178], UX: [448, 384]
  };
  /* Dónde se dibuja el ✓ (sobre el destino) o la ✕ (donde se pierde) */
  var MARCAS = {
    U: [402, 430], N: [628, 332], T: [804, 228], W: [532, 224], H: [564, 312], D: [810, 316], R: [652, 24], I: [752, 24],
    S: [970, 208], BX: [300, 178], HX: [610, 428], UX: [448, 384]
  };
  /* Zonas que se pueden pulsar: [x, y, ancho, alto] */
  var ZONAS = {
    I: [744, 0, 246, 92], R: [344, 0, 312, 106], S: [856, 196, 126, 206], W: [330, 220, 208, 86], U: [14, 288, 390, 164], N: [446, 328, 184, 118]
  };
  var NOMBRE = { I: 'Internet', R: 'el router del aula', S: 'el servidor', W: 'Windows', U: 'Ubuntu', N: 'el router virtual del NAT' };
  var DESDE = { ubuntu: 'desde Ubuntu', windows: 'desde Windows', servidor: 'desde el servidor' };
  var NODO_DE = { ubuntu: 'U', windows: 'W', servidor: 'S' };

  var SIN_ANIM = /[?&]sinanim(?:[=&]|$)/.test(location.search) ||
    !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

  /* ---------- piezas del SVG ---------- */
  function linea(a, b, color, ancho) {
    return '<line x1="' + a[0] + '" y1="' + a[1] + '" x2="' + b[0] + '" y2="' + b[1] + '" stroke="' + color + '" stroke-width="' + ancho + '" stroke-linecap="round"/>';
  }
  function texto(x, y, t, o) {
    o = o || {};
    return '<text x="' + x + '" y="' + y + '" text-anchor="' + (o.ancla || 'start') + '" font-family="' + (o.mono ? MONO : SANS) +
      '" font-size="' + (o.fs || 18) + '" font-weight="' + (o.peso || 700) + '" fill="' + (o.color || C.navy) + '">' + esc(t) + '</text>';
  }
  function imagen(base, nombre, x, y, w, h) {
    return '<image href="' + base + nombre + '" x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" preserveAspectRatio="xMidYMid meet"/>';
  }
  function ancho(t, fs) { return Math.round(t.length * fs * 0.6 + fs * 1.2); }
  /* Etiqueta de IP con el color de su red (o «neutro»: blanca con borde; «ko»: roja) */
  function etiqueta(x, y, t, red, o) {
    o = o || {};
    var fs = o.fs || 17, h = o.h || Math.round(fs * 1.6);
    var w = ancho(t, fs);
    var x0 = o.ancla === 'end' ? x - w : o.ancla === 'middle' ? x - w / 2 : x;
    var fondo = red === 'neutro' ? '#FFFFFF' : red === 'ko' ? C.ko : C[red];
    var tinta = red === 'neutro' ? C.navy : '#FFFFFF';
    var borde = red === 'neutro' ? ' stroke="' + C.navy + '" stroke-width="2"' : '';
    var s = '';
    if (o.destello) s += '<rect class="rv-destello" x="' + (x0 - 7) + '" y="' + (y - 7) + '" width="' + (w + 14) + '" height="' + (h + 14) + '" rx="' + ((h + 14) / 2) + '" fill="' + C.yellow + '"/>';
    s += '<rect x="' + x0 + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + (h / 2) + '" fill="' + fondo + '"' + borde + '/>';
    s += '<text x="' + (x0 + w / 2) + '" y="' + (y + h / 2 + fs * 0.36).toFixed(1) + '" text-anchor="middle" font-family="' + (red === 'ko' ? SANS : MONO) +
      '" font-size="' + fs + '" font-weight="700" fill="' + tinta + '">' + esc(t) + '</text>';
    return s;
  }
  /* Marca «DHCP» encendida (fondo azul marino, punto amarillo) o apagada */
  function dhcp(x, y, w, t, encendido, fs) {
    fs = fs || 15;
    var h = Math.round(fs * 1.8), s = '';
    if (encendido) {
      s += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="8" fill="' + C.navy + '"/>';
      s += '<circle cx="' + (x + 14) + '" cy="' + (y + h / 2) + '" r="5" fill="' + C.yellow + '"/>';
      s += texto(x + 25, y + h / 2 + fs * 0.36, t, { fs: fs, peso: 800, color: C.yellow });
    } else {
      s += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="8" fill="#FFFFFF" stroke="#9AA3B5" stroke-width="2" stroke-dasharray="6 4"/>';
      s += '<circle cx="' + (x + 14) + '" cy="' + (y + h / 2) + '" r="5" fill="none" stroke="#9AA3B5" stroke-width="2"/>';
      s += texto(x + 25, y + h / 2 + fs * 0.36, t, { fs: fs, peso: 800, color: C.otra });
    }
    return s;
  }
  function marca(p, bien) {
    var color = bien ? C.ok : C.ko;
    return '<g class="rv-marca"><circle cx="' + p[0] + '" cy="' + p[1] + '" r="18" fill="' + (bien ? color : '#FFFFFF') + '" stroke="' + color + '" stroke-width="4"/>' +
      '<text x="' + p[0] + '" y="' + (p[1] + 8) + '" text-anchor="middle" font-family="' + SANS + '" font-size="23" font-weight="800" fill="' + (bien ? '#FFFFFF' : color) + '">' + (bien ? '✓' : '✕') + '</text></g>';
  }
  /* Un equipo que se puede pulsar: zona de pulsación + su dibujo */
  function nodo(id, dibujo, origenId) {
    var z = ZONAS[id], yo = id === origenId;
    return '<g class="rv-nodo' + (yo ? ' rv-yo' : '') + '" data-nodo="' + id + '" tabindex="0" role="button" aria-label="' +
      esc(yo ? 'Estás en ' + NOMBRE[id] : 'Hacer ping a ' + NOMBRE[id]) + '">' +
      '<rect class="rv-zona" x="' + z[0] + '" y="' + z[1] + '" width="' + z[2] + '" height="' + z[3] + '" rx="16"/>' + dibujo + '</g>';
  }
  /* «Estás aquí»: halo del color del equipo y rótulo */
  function aqui(origen) {
    var n = NODOS[NODO_DE[origen]], col = C[origen];
    var rot = { ubuntu: [348, 306], windows: [378, 278], servidor: [918, 378] }[origen];
    var tinta = origen === 'ubuntu' ? C.navy : '#FFFFFF';
    return '<circle cx="' + n[0] + '" cy="' + n[1] + '" r="' + (origen === 'windows' ? 54 : 60) + '" fill="' + col + '" fill-opacity=".22" stroke="' + col + '" stroke-width="4"/>' +
      '<rect x="' + (rot[0] - 50) + '" y="' + rot[1] + '" width="100" height="24" rx="12" fill="' + col + '"/>' +
      texto(rot[0], rot[1] + 17, 'estás aquí', { fs: 15, peso: 800, color: tinta, ancla: 'middle' });
  }

  function esquema(c, origen, base, destello) {
    var s = [], o = NODO_DE[origen];
    // Leyenda: cada color, una red
    s.push(texto(14, 24, 'Cada color es una red', { fs: 18, peso: 800 }));
    LEYENDA.filter(function (l) { return l[0] !== 'otra' || c.red === 'otra'; }).forEach(function (l, i) {
      var y = 51 + i * 25;
      s.push('<rect x="14" y="' + (y - 14) + '" width="30" height="18" rx="5" fill="' + C[l[0]] + '"/>');
      s.push(texto(52, y, l[1], { fs: 16, peso: 600 }));
    });

    // Enlaces (debajo de los equipos)
    s.push(linea(NODOS.R, NODOS.I, C.navy, 5));
    s.push(linea(NODOS.R, NODOS.BR, C.aula, 6));
    s.push(linea([24, 178], [984, 178], C.aula, 8));
    s.push(linea(NODOS.BS, NODOS.S, C.aula, 6));
    s.push(texto(28, 166, 'Red del aula · 192.168.1.x', { fs: 18, peso: 800, color: C.aula }));
    s.push('<rect x="10" y="218" width="826" height="246" rx="26" fill="' + C.caja + '" stroke="' + C.sky + '" stroke-width="3"/>');
    s.push(texto(30, 252, 'Anfitrión', { fs: 25, peso: 800 }));
    s.push(texto(30, 276, 'tu PC con Windows 11', { fs: 16, peso: 500, color: C.muted }));
    s.push(linea(NODOS.W, NODOS.T, C.navy, 5));
    s.push(linea(NODOS.T, NODOS.BT, C.aula, 6));
    if (c.modo === 'nat') {
      s.push(linea(NODOS.U, NODOS.N, C.nat, 6));
      s.push(linea(NODOS.N, NODOS.T, C.navy, 5));
    } else if (c.modo === 'puente') {
      s.push(linea(NODOS.U, NODOS.T, C.aula, 6));
    } else {
      s.push(linea(NODOS.W, NODOS.H, C.navy, 5));
      s.push(linea(NODOS.UB, [812, 428], C.anfitrion, 6));
      s.push(linea(NODOS.H, NODOS.HB, C.anfitrion, 6));
      s.push(linea(NODOS.D, NODOS.DB, C.anfitrion, 6));
    }
    // La tarjeta de red de Windows lleva su IP dentro: la IP es de la tarjeta, no del cable
    s.push('<rect x="612" y="226" width="192" height="72" rx="12" fill="' + C.navy + '"/>');
    s.push(texto(708, 251, 'Tarjeta de red', { fs: 18, peso: 700, color: '#FFFFFF', ancla: 'middle' }));
    s.push(etiqueta(708, 261, WINDOWS, 'aula', { ancla: 'middle', fs: 16 }));

    // «Estás aquí», debajo de los equipos
    s.push(aqui(origen));

    // Internet
    s.push(nodo('I', imagen(base, 'red-internet.webp', 748, 2, 100, 96) +
      texto(856, 40, 'Internet', { fs: 21, peso: 800 }) + etiqueta(856, 50, INTERNET, 'neutro'), o));
    // Router del aula, con su DHCP
    s.push(nodo('R', imagen(base, 'red-router.webp', 540, 2, 110, 94) +
      texto(528, 30, 'Router del aula', { fs: 21, peso: 800, ancla: 'end' }) +
      etiqueta(528, 40, ROUTER, 'aula', { ancla: 'end' }) +
      dhcp(352, 75, 176, c.dhcp ? 'DHCP encendido' : 'DHCP apagado', c.dhcp), o));
    // Servidor del aula
    s.push(nodo('S', imagen(base, 'red-pc-aula.webp', 866, 202, 104, 108) +
      texto(918, 334, 'Servidor', { fs: 20, peso: 800, ancla: 'middle' }) +
      etiqueta(918, 344, SERVIDOR, 'aula', { ancla: 'middle' }), o));
    // Windows
    s.push(nodo('W', imagen(base, 'red-anfitrion.webp', 430, 222, 100, 76) +
      texto(422, 266, 'Windows', { fs: 19, peso: 800, ancla: 'end' }), o));

    // Lo que cambia con el modo
    if (c.modo === 'nat') {
      s.push(nodo('N', '<rect x="448" y="330" width="180" height="114" rx="16" fill="' + C.yellow + '"/>' +
        texto(538, 356, 'NAT', { fs: 22, peso: 800, ancla: 'middle' }) +
        texto(538, 376, 'router virtual', { fs: 16, peso: 600, ancla: 'middle' }) +
        etiqueta(538, 384, NAT_PUERTA, 'nat', { ancla: 'middle', fs: 16 }) +
        dhcp(496, 414, 84, 'DHCP', true, 13), o));
    } else if (c.modo === 'puente') {
      s.push('<rect x="453" y="317" width="92" height="30" rx="15" fill="#FFFFFF" stroke="' + C.aula + '" stroke-width="3"/>');
      s.push(texto(499, 338, 'Puente', { fs: 17, peso: 800, color: C.aula, ancla: 'middle' }));
    } else {
      s.push('<rect x="396" y="310" width="168" height="66" rx="12" fill="' + C.navy + '"/>');
      s.push(texto(480, 333, 'Tarjeta Host-Only', { fs: 15, peso: 700, color: '#FFFFFF', ancla: 'middle' }));
      s.push(etiqueta(480, 342, HO_WIN, 'anfitrion', { ancla: 'middle', fs: 16 }));
      s.push(dhcp(638, 314, 186, 'DHCP de VirtualBox', true, 14));
      s.push(etiqueta(730, 346, HO_DHCP, 'anfitrion', { ancla: 'middle', fs: 16 }));
      s.push(texto(436, 454, 'Red solo anfitrión · 192.168.56.x', { fs: 15, peso: 800, color: C.anfitrion }));
    }

    // Ubuntu: su IP grande, su puerta de enlace y quién le da la IP
    var u = imagen(base, 'red-vm.webp', 300, 336, 96, 96);
    u += texto(288, 306, 'Ubuntu', { fs: 22, peso: 800, ancla: 'end' });
    u += c.ip ? etiqueta(288, 316, c.ip, c.red, { ancla: 'end', fs: 23, h: 38, destello: destello })
      : etiqueta(288, 316, 'sin IP', 'ko', { ancla: 'end', fs: 21, h: 38, destello: destello });
    if (c.puerta) {
      var wp = ancho(c.puerta, 14);
      u += etiqueta(288, 362, c.puerta, c.red, { ancla: 'end', fs: 14, h: 24 });
      u += texto(288 - wp - 7, 379, 'puerta de enlace', { fs: 15, peso: 600, color: C.muted, ancla: 'end' });
    } else {
      u += texto(288, 379, 'sin puerta de enlace', { fs: 15, peso: 600, color: '#8A93A6', ancla: 'end' });
    }
    u += texto(288, 408, c.dadaPor, { fs: 15, peso: 700, color: c.da === 'nadie' ? C.ko : C.navy, ancla: 'end' });
    s.push(nodo('U', u, o));

    s.push('<g class="rv-capa"></g>');
    return '<g>' + s.join('') + '</g>';
  }

  /* ---------- terminal ---------- */
  var OJO = /(64 bytes from|\d+ received|La red es inaccesible|Destination Host Unreachable|Respuesta desde|recibidos = \d+|Tiempo de espera agotado|Host de destino inaccesible|inet [\d.]+|default via [\d.]+|Dirección IPv4[ .]*: [\d.]+|Puerta de enlace predeterminada[ .]*: [\d.]+)/g;
  function lineaHtml(l) {
    if (typeof l === 'object') return '<p class="rv-gris">' + esc(l.g) + '</p>';
    return '<p>' + esc(l).replace(OJO, '<span class="rv-ojo">$1</span>') + '</p>';
  }
  function promptHtml(origen) {
    if (origen === 'windows') return '<span class="rv-pw">C:\\&gt;</span>';
    return '<span class="rv-pu">' + (origen === 'servidor' ? 'admin@servidor' : 'lucia@ubuntu-lucia') + '</span>:<span class="rv-pd">~</span>$';
  }
  var BARRA = { ubuntu: 'En Ubuntu · Terminal', windows: 'En Windows · Terminal', servidor: 'En el servidor · Terminal' };
  var INSIGNIA = { ok: ['rv-chip-ok', '✓ Contesta'], ko: ['rv-chip-ko', '✕ No contesta'], nada: ['rv-chip-nada', 'No sirve de prueba'] };

  /* ---------- montaje ---------- */
  function monta(el) {
    if (el.__redVM) return;
    el.__redVM = true;
    var base = el.getAttribute('data-img') || 'img/ia/';

    var cab = document.createElement('div');
    cab.className = 'rv-cab';
    while (el.firstChild) cab.appendChild(el.firstChild);

    el.innerHTML =
      '<div class="rv-izq">' +
        '<div class="rv-bloque">' +
          '<p class="rv-bloque-t"><span class="rv-n">1</span>Conectar a</p>' +
          '<p class="rv-donde">En VirtualBox, en Configuración › Red</p>' +
          '<div class="rv-modos" role="group" aria-label="Conectar a">' +
            '<button type="button" data-modo="nat">NAT</button>' +
            '<button type="button" data-modo="puente">Adaptador puente</button>' +
            '<button type="button" data-modo="anfitrion">Adaptador sólo anfitrión</button>' +
          '</div>' +
        '</div>' +
        '<div class="rv-bloque">' +
          '<p class="rv-bloque-t"><span class="rv-n">2</span>DHCP del aula</p>' +
          '<div class="rv-interruptor" role="group" aria-label="DHCP del aula">' +
            '<button type="button" data-dhcp="1">Encendido</button>' +
            '<button type="button" data-dhcp="0">Apagado</button>' +
          '</div>' +
        '</div>' +
        '<div class="rv-form" hidden>' +
          '<p class="rv-form-t">IP a mano</p>' +
          '<p class="rv-form-sub">Como en Ubuntu: Red › Cableado › IPv4 › Manual</p>' +
          '<div class="rv-campos">' +
            '<label class="rv-campo"><span>Dirección</span><input type="text" class="rv-in-ip" inputmode="decimal" autocomplete="off" spellcheck="false" maxlength="15"></label>' +
            '<div class="rv-campo"><span>Máscara de red</span><p class="rv-fijo">255.255.255.0</p></div>' +
            '<label class="rv-campo"><span>Puerta de enlace</span><input type="text" class="rv-in-puerta" inputmode="decimal" autocomplete="off" spellcheck="false" maxlength="15"></label>' +
          '</div>' +
          '<div class="rv-form-pie">' +
            '<button type="button" class="rv-btn rv-btn-azul rv-aplicar">Aplicar</button>' +
            '<button type="button" class="rv-btn rv-btn-linea rv-quitar">Quitar</button>' +
          '</div>' +
          '<p class="rv-msg" role="status" aria-live="polite"></p>' +
        '</div>' +
      '</div>' +
      '<div class="rv-dcha">' +
        '<div class="rv-esquema"><svg viewBox="0 0 1000 470" role="img" aria-label="Esquema de la red: internet, el router del aula, el servidor y el anfitrión con la máquina virtual Ubuntu. Pulsa un equipo para hacerle ping."></svg></div>' +
        '<div class="rv-estas"><span>Estás en:</span>' +
          '<div class="rv-pestanas" role="group" aria-label="Estás en">' +
            '<button type="button" data-origen="ubuntu"><i></i>Ubuntu</button>' +
            '<button type="button" data-origen="windows"><i></i>Windows</button>' +
            '<button type="button" data-origen="servidor"><i></i>Servidor</button>' +
          '</div>' +
        '</div>' +
        '<div class="rv-term">' +
          '<p class="rv-barra"><span class="rv-barra-t"></span><span class="rv-chip" hidden></span></p>' +
          '<div class="rv-txt"><div class="rv-salida"></div>' +
            '<p class="rv-entrada"><span class="rv-prompt"></span> <input type="text" class="rv-cmd" autocomplete="off" spellcheck="false" aria-label="Escribe una orden"></p>' +
          '</div>' +
        '</div>' +
        '<p class="rv-porque" aria-live="polite"></p>' +
      '</div>';

    var $ = function (sel) { return el.querySelector(sel); };
    var $$ = function (sel) { return Array.prototype.slice.call(el.querySelectorAll(sel)); };
    $('.rv-izq').insertBefore(cab, $('.rv-izq').firstChild);

    var svg = $('.rv-esquema svg');
    var inIp = $('.rv-in-ip'), inPuerta = $('.rv-in-puerta'), msg = $('.rv-msg'), cmd = $('.rv-cmd');
    var estado = { modo: 'nat', dhcp: true, ip: '', puerta: '' };
    var origen = 'ubuntu';
    var turno = 0;            // cada cambio o cada orden nueva anula la animación en marcha
    var ipAntes = calcula(estado).ip;

    function pista() {
      return 'Pulsa un equipo del esquema para hacerle ping ' + DESDE[origen] + '.';
    }
    /* El terminal: una orden y su salida (sin historial) */
    function pintaTerm(t) {
      t = t || {};
      $('.rv-barra').className = 'rv-barra rv-' + origen.charAt(0);
      $('.rv-barra-t').textContent = BARRA[origen];
      $('.rv-prompt').innerHTML = promptHtml(origen);
      var chip = $('.rv-chip');
      if (t.insignia) { chip.hidden = false; chip.className = 'rv-chip ' + INSIGNIA[t.insignia][0]; chip.textContent = INSIGNIA[t.insignia][1]; }
      else chip.hidden = true;
      var h = '';
      if (t.orden) h += '<p>' + promptHtml(origen) + ' ' + esc(t.orden) + '</p>';
      if (t.enCurso) h += '<p class="rv-gris">…</p>';
      else if (t.salida) h += t.salida.map(lineaHtml).join('');
      $('.rv-salida').innerHTML = h;
      $('.rv-porque').textContent = t.porque != null ? t.porque : pista();
    }
    function capa() { return svg.querySelector('.rv-capa'); }

    function pinta(destello) {
      var c = calcula(estado);
      $$('.rv-modos button').forEach(function (b) {
        var on = b.getAttribute('data-modo') === estado.modo;
        b.classList.toggle('rv-activo', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      $$('.rv-interruptor button').forEach(function (b) {
        var on = (b.getAttribute('data-dhcp') === '1') === estado.dhcp;
        b.classList.toggle('rv-activo', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      $$('.rv-pestanas button').forEach(function (b) {
        var on = b.getAttribute('data-origen') === origen;
        b.className = 'rv-' + b.getAttribute('data-origen').charAt(0) + (on ? ' rv-activo' : '');
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      $('.rv-form').hidden = !(estado.modo === 'puente' && !estado.dhcp);
      svg.innerHTML = esquema(c, origen, base, destello && !SIN_ANIM);
      $$('.rv-nodo').forEach(function (g) {
        var pulsa = function () { pulsaNodo(g.getAttribute('data-nodo')); };
        g.addEventListener('click', function (e) { e.stopPropagation(); pulsa(); });
        g.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); pulsa(); }
        });
      });
    }

    /* Cambio de mando, de IP o de pestaña: el terminal se limpia */
    function cambia(fn) {
      turno++;
      fn();
      var nueva = calcula(estado).ip;
      var destello = nueva !== ipAntes;
      ipAntes = nueva;
      pinta(destello);
      pintaTerm();
      cmd.value = '';
    }
    function olvidaManual() {
      estado.ip = ''; estado.puerta = '';
      inIp.value = ''; inPuerta.value = '';
      inIp.classList.remove('rv-mal'); inPuerta.classList.remove('rv-mal');
      msg.textContent = ''; msg.className = 'rv-msg';
    }

    $$('.rv-modos button').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        var m = b.getAttribute('data-modo');
        if (m !== estado.modo) cambia(function () { estado.modo = m; olvidaManual(); });
      });
    });
    $$('.rv-interruptor button').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        var v = b.getAttribute('data-dhcp') === '1';
        if (v !== estado.dhcp) cambia(function () { estado.dhcp = v; olvidaManual(); });
      });
    });
    $$('.rv-pestanas button').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        var o = b.getAttribute('data-origen');
        if (o !== origen) cambia(function () { origen = o; });
      });
    });

    function aplica() {
      var v = valida(inIp.value, inPuerta.value);
      inIp.classList.toggle('rv-mal', !v.ok && v.campo === 'ip');
      inPuerta.classList.toggle('rv-mal', !v.ok && v.campo === 'puerta');
      if (!v.ok) { msg.textContent = v.msg; msg.className = 'rv-msg rv-msg-mal'; return; }
      inIp.value = v.ip; inPuerta.value = v.puerta;
      cambia(function () { estado.ip = v.ip; estado.puerta = v.puerta; });
      msg.textContent = 'Aplicada. Mira el esquema.';
      msg.className = 'rv-msg rv-msg-bien';
    }
    $('.rv-aplicar').addEventListener('click', function (e) { e.stopPropagation(); aplica(); });
    $('.rv-quitar').addEventListener('click', function (e) { e.stopPropagation(); cambia(olvidaManual); });
    [inIp, inPuerta].forEach(function (inp) {
      inp.addEventListener('keydown', function (e) {
        e.stopPropagation();                       // que no lo tomen las flechas, la N, la C ni la B del deck
        if (e.key === 'Enter') { e.preventDefault(); aplica(); }
      });
      inp.addEventListener('input', function () { inp.classList.remove('rv-mal'); });
    });
    cmd.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); var t = cmd.value; cmd.value = ''; ejecuta(t); }
    });
    // Espacio o Intro sobre un botón: que lo pulse, sin pasar de diapositiva
    $$('button').forEach(function (b) {
      b.addEventListener('keydown', function (e) { if (e.key === ' ' || e.key === 'Enter') e.stopPropagation(); });
    });
    // Pulsar en el terminal pone el cursor en la línea de entrada
    $('.rv-term').addEventListener('click', function (e) { e.stopPropagation(); cmd.focus(); });

    /* ---------- órdenes y pings ---------- */
    function espera(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

    function anima(r, mio) {
      var pts = r.camino.map(function (n) { return NODOS[n]; });
      if (SIN_ANIM) return Promise.resolve();
      if (pts.length < 2) return espera(400);
      var ruta = r.res === 'ok' ? pts.concat(pts.slice(0, -1).reverse()) : pts;
      var tramos = [0], total = 0;
      for (var i = 1; i < ruta.length; i++) {
        total += Math.hypot(ruta[i][0] - ruta[i - 1][0], ruta[i][1] - ruta[i - 1][1]);
        tramos.push(total);
      }
      var x0 = ruta[0][0], y0 = ruta[0][1];
      var punto = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      punto.setAttribute('cx', x0); punto.setAttribute('cy', y0); punto.setAttribute('r', '13');
      punto.setAttribute('fill', C[origen]); punto.setAttribute('stroke', '#FFFFFF'); punto.setAttribute('stroke-width', '3');
      punto.setAttribute('class', 'rv-punto');
      capa().appendChild(punto);
      var kf = ruta.map(function (q, j) {
        return { transform: 'translate(' + (q[0] - x0) + 'px,' + (q[1] - y0) + 'px)', offset: total ? tramos[j] / total : j / (ruta.length - 1) };
      });
      var dur = Math.max(900, Math.min(2000, total * 0.95));
      var a = punto.animate(kf, { duration: dur, easing: 'linear', fill: 'forwards' });
      return a.finished.then(function () {
        if (r.res === 'nada') return espera(250).then(function () { punto.remove(); if (mio !== turno) throw new Error('anulado'); });
        punto.remove();
        if (mio !== turno) throw new Error('anulado');
      }, function () { punto.remove(); throw new Error('anulado'); });
    }

    function hazPing(ip, textoOrden) {
      var mio = ++turno;
      var r = ping(estado, origen, ip);
      capa().innerHTML = '';
      pintaTerm({ orden: textoOrden, enCurso: !SIN_ANIM, porque: SIN_ANIM ? r.porque : 'Mira el esquema: el punto es el ping.' });
      return anima(r, mio).then(function () {
        if (mio !== turno) return;
        if (r.marca && MARCAS[r.marca]) capa().innerHTML = marca(MARCAS[r.marca], r.res === 'ok');
        pintaTerm({ orden: textoOrden, salida: r.salida, insignia: r.res, porque: r.porque });
      }, function () {});
    }

    function ejecuta(texto) {
      var r = orden(estado, origen, texto);
      if (r.tipo === 'nada') return;
      turno++;
      capa().innerHTML = '';
      if (r.tipo === 'limpia') { pintaTerm(); return; }
      var t = String(texto).trim().replace(/\s+/g, ' ');
      if (r.tipo === 'ping') { hazPing(r.ip, t); return; }
      pintaTerm({ orden: t, salida: r.salida, porque: '' });
    }

    function pulsaNodo(n) {
      if (n === NODO_DE[origen]) { turno++; capa().innerHTML = ''; pintaTerm({ porque: 'Ya estás en este equipo.' }); return; }
      var ip = destino(estado, origen, n);
      if (!ip) { turno++; capa().innerHTML = ''; pintaTerm({ porque: SIN_IP_DESTINO }); return; }
      hazPing(ip, (origen === 'windows' ? 'ping ' : 'ping -c 4 ') + ip);
    }

    pinta(false);
    pintaTerm();
  }

  function init() { Array.prototype.forEach.call(document.querySelectorAll('.red-vm'), monta); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
