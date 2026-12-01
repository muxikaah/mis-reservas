# Clasificación de gastos por tipo

## Diseño y persistencia

La clasificación y las reglas se guardan dentro del campo `app_state` JSONB de la fila familiar existente en `public.expense_app_shared_state`. No se crean tablas, columnas, funciones ni políticas nuevas. Se conserva RLS: solo las dos cuentas autorizadas del mismo espacio pueden leer o actualizar esa fila. La tabla antigua `expense_app_state` queda intacta.

Al abrir por primera vez, cada gasto que aún no tenga tipo se normaliza como `pending`. Esta normalización no modifica importe, fecha, categoría, reserva, saldo ni tarjeta. El titular sincroniza el estado normalizado a la fila compartida; la copia local anterior queda en `mis-reservas-v1-respaldo`. Si ocurre un conflicto simultáneo, la app conserva aparte `mis-reservas-v1-respaldo-conflicto`.

## Funcionalidades

- Módulo «Gastos por tipo», debajo de Gastos por categoría, compara el mes seleccionado con el anterior.
- Seis tipos fijos: Esenciales, Optimizables, Discrecionales, Evitables, Extraordinarios y Pendientes de clasificar. Los nombres visibles se pueden ajustar desde el engranaje; las definiciones orientan su uso. Los tipos del sistema no se eliminan para proteger los totales.
- El detalle expandible permite clasificar cada movimiento manualmente o restablecer su clasificación automática.
- La clasificación masiva filtra por mes, descripción, categoría, tipo actual e importes mínimo/máximo.
- Las reglas combinan condiciones AND, priorizan el número mayor y muestran una vista previa de movimientos e importes antes de aplicarse al historial. Las decisiones manuales y los extraordinarios quedan fuera de la aplicación automática.
- La carga de gastos muestra categoría antes que descripción, cinco conceptos más usados por categoría durante los 90 días anteriores y un selector de tarjeta solo para la reserva «Gastos Tarjeta».
- Los conceptos frecuentes se calculan sobre el estado familiar compartido, agrupando mayúsculas/minúsculas. No se modificó el flujo de importación existente.

El subtotal habitual incluye solo los cuatro tipos habituales clasificados. Excluye extraordinarios y pendientes. El total real suma todos los gastos del mes.

## Pruebas

Desde la raíz del repositorio:

```sh
node --test tests/expense-classification.test.cjs
```

La suite comprueba normalización de movimientos antiguos, combinación de reglas, coincidencias exactas/parciales, prioridad, protección de decisiones manuales, protección de extraordinarios y conciliación de los totales.

## Recuperación

1. Para volver atrás, revertir en GitHub el commit de integración que publica la rama y esperar la nueva publicación de Pages desde `main`.
2. La clasificación es metadato adicional: el respaldo local anterior permite recuperar el JSON previo si hiciera falta. No se aplica ninguna migración de esquema ni se reescriben movimientos financieros.
3. Antes de cualquier restauración del respaldo, verificar cuál es la copia más reciente del espacio familiar para no reemplazar cambios hechos por la otra cuenta después del respaldo.

## Comprobaciones manuales antes de dar la función por aprobada

- Revisar el módulo en computadora y teléfono, expandir un tipo y clasificar un movimiento.
- Clasificar varios movimientos con filtros, crear una regla con vista previa y comprobar la prioridad.
- Cambiar manualmente un movimiento y volver a ejecutar reglas: la elección manual debe quedar igual.
- Crear un gasto nuevo con regla y sin regla; el segundo debe quedar pendiente.
- Confirmar que las dos cuentas del mismo espacio ven la clasificación y que otra cuenta no puede acceder.
- Confirmar una exportación/importación del flujo habitual.
